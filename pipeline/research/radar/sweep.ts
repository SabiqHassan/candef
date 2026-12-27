/**
 * Rounds radar (P-68): one sweep. Reads the enabled sources since the last sweep, keeps Canadian
 * funding leads, matches them to CANDEF companies and writes a dated lead list to
 * research-cache/radar/ (gitignored). It never writes to research/: turning a lead into a record is
 * the runbook's job (docs/RADAR.md), after the primary source is read.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Corpus } from "../../../src/domain/schema/corpus";
import { robotsAllows, USER_AGENT, visibleText } from "../capture";
import {
  buildNameIndex,
  federalRowsFor,
  findMentions,
  matchName,
  type FederalRows,
  type NameIndex,
  type OrgRef,
} from "./match";
import {
  extractAmounts,
  FORM_D_TYPES,
  formDPrimaryDocUrl,
  FUNDING_SIGNAL,
  parseDailyIndex,
  parseFeed,
  parseFormDSubmission,
  inScope,
  type FormD,
} from "./parse";
import {
  CANADA_STATE_CODES,
  GC_NEWS,
  isCanadianStateCode,
  RSS_SOURCES,
  SEC_FORM_D,
  type RadarSource,
} from "./sources";

/** existing: about a CANDEF company; candidate: possibly a new company in scope; low/fund: listed in leads.json only. */
type Relevance = "existing" | "candidate" | "low" | "fund";

interface RadarLead {
  id: string;
  source: string;
  kind: "private_round" | "government_announcement" | "news";
  relevance: Relevance;
  /** Filing date or publication date, YYYY-MM-DD when known. */
  date: string | null;
  title: string;
  url: string;
  reportedName: string | null;
  place: string | null;
  matches: (OrgRef & { how: "exact-name" | "mention" })[];
  formD?: ReturnType<typeof formDLead>["formD"];
  /** Dollar amounts as written in an announcement (short facts, not excerpts). */
  amounts?: string[];
  department?: string;
  /** Defence, security, space or dual-use words appear. */
  inScopeWords?: boolean;
  federal?: FederalRows | null;
}

interface SweepOptions {
  corpus: Corpus;
  cacheDir: string;
  /** YYYY-MM-DD (the sweep's date). */
  today: string;
  /** Overrides the per-source start date (default: the day after the last sweep, else 7 days ago). */
  since?: string;
  until?: string;
  only?: string[];
  /** Cap on SEC requests in one sweep (a later sweep continues where this one stopped). */
  maxSecRequests?: number;
  /** Cap on government release pages opened in one sweep. */
  maxPages?: number;
  /** grant-ask lead index (JSON lines), used to flag new filers that have federal defence or space rows. */
  federalIndexFile?: string | null;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  log?: (message: string) => void;
  /** Write nothing (state or leads); print only. */
  dryRun?: boolean;
}

const CORE_INDUSTRIES = new Set<string | null>([
  "Computers",
  "Telecommunications",
  "Other Technology",
  "Manufacturing",
  "Business Services",
  "Other",
  "Energy Conservation",
  "Environmental Services",
  "Other Energy",
  "Electric Utilities",
]);

type FeedItem = ReturnType<typeof parseFeed>[number];

/** YYYY-MM-DD from an ISO or RFC 822 date, or null. */
function isoDate(raw: string | null): string | null {
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

const writeJson = (file: string, value: unknown) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

const newState = () => ({
  version: 1,
  sec: {
    lastCompleteDate: null as string | null,
    ciks: {} as Record<string, string>,
    seen: [] as string[],
  },
  gcnews: { lastRunDate: null as string | null, seen: [] as string[] },
  rss: {} as Record<string, { seen: string[] }>,
  sweeps: [] as { at: string; since: string; until: string; leads: number; dir: string }[],
});
type RadarState = ReturnType<typeof newState>;

export function loadState(cacheDir: string): RadarState {
  const file = join(cacheDir, "radar", "state.json");
  return { ...newState(), ...(existsSync(file) && JSON.parse(readFileSync(file, "utf8"))) };
}

function saveState(cacheDir: string, state: RadarState) {
  for (const source of [state.sec, state.gcnews, ...Object.values(state.rss)])
    source.seen = source.seen.slice(-20_000);
  state.sweeps = state.sweeps.slice(-200);
  writeJson(join(cacheDir, "radar", "state.json"), state);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Weekdays from `since` to `until`, inclusive, at most 401 (EDGAR publishes no index on weekends). */
export function weekdays(since: string, until: string): string[] {
  const out: string[] = [];
  for (let d = since; d <= until && out.length <= 400; d = addDays(d, 1))
    if (new Date(`${d}T00:00:00Z`).getUTCDay() % 6 !== 0) out.push(d);
  return out;
}

export function dailyIndexUrl(date: string): string {
  const [y, m, d] = date.split("-");
  return `${SEC_FORM_D.url}${y}/QTR${Math.ceil(Number(m) / 3)}/form.${y}${m}${d}.idx`;
}

/** Robots-aware, per-host throttled GET. A host whose robots.txt cannot be read (5xx, network) is skipped. */
class PoliteClient {
  requests = 0;
  /** Per host: its rules ("" when it has none), or null when they could not be read. */
  private robots = new Map<string, string | null>();
  private next = new Map<string, number>();
  constructor(private readonly o: Pick<SweepOptions, "fetchImpl" | "sleep" | "now">) {}

  private async request(url: URL, rate: number, timeoutMs: number, init: RequestInit = {}) {
    const { fetchImpl = fetch, sleep = setTimeout, now = Date.now } = this.o;
    const wait = (this.next.get(url.host) ?? 0) - now();
    if (wait > 0) await sleep(wait);
    this.next.set(url.host, now() + 1000 / rate);
    const res = await fetchImpl(url, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
      ...init,
    });
    this.requests++;
    return res;
  }

  private async readRobots(url: URL, rate: number): Promise<string | null> {
    try {
      const res = await this.request(new URL("/robots.txt", url), rate, 20_000);
      if (res.ok) return await res.text();
      return res.status === 404 || res.status === 410 ? "" : null;
    } catch {
      return null;
    }
  }

  /** `error` is null only for HTTP 200; `status` is 0 when no answer was read. */
  async get(address: string, { ratePerSecond: rate }: RadarSource) {
    const url = new URL(address);
    const failed = (error: string) => ({ status: 0, text: "", error });
    if (!this.robots.has(url.host)) this.robots.set(url.host, await this.readRobots(url, rate));
    const robots = this.robots.get(url.host) ?? null;
    if (robots === null) return failed(`robots.txt of ${url.host} could not be read`);
    if (robots && !robotsAllows(robots, USER_AGENT, url.pathname + url.search))
      return failed(`robots.txt of ${url.host} disallows ${url.pathname}`);
    try {
      const res = await this.request(url, rate, 30_000, { redirect: "follow" });
      const text = await res.text();
      return { status: res.status, text, error: res.status === 200 ? null : `HTTP ${res.status}` };
    } catch (e) {
      return failed(`${url.host}: ${(e as Error).message}`);
    }
  }
}

function place(city: string | null, code: string | null): string | null {
  const name = city?.replace(/\b\w+/g, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase());
  const province = code && CANADA_STATE_CODES[code.toUpperCase()];
  return [name, province].filter(Boolean).join(", ") || null;
}

export function formDLead(d: FormD, index: NameIndex) {
  const {
    filedOn,
    filerName,
    businessState,
    businessCity,
    entityName,
    issuerState,
    issuerCity,
    ...formD
  } = d;
  const reportedName = entityName ?? filerName;
  const matches = new Map(
    [reportedName, filerName]
      .flatMap((name) => matchName(index, name))
      .map((org) => [org.orgId, { ...org, how: "exact-name" as const }]),
  );
  const relevance = (): Relevance => {
    if (matches.size) return "existing";
    if (
      d.investmentFundType ||
      d.industryGroup === "Pooled Investment Fund" ||
      d.securities.includes("pooled investment fund interest")
    )
      return "fund";
    return CORE_INDUSTRIES.has(d.industryGroup) ? "candidate" : "low";
  };
  return {
    id: `sec:${d.accession}`,
    source: SEC_FORM_D.id,
    kind: "private_round" as const,
    relevance: relevance(),
    date: filedOn,
    title: `Form ${d.submissionType}: ${reportedName}`,
    url: formDPrimaryDocUrl(d.cik, d.accession),
    reportedName,
    place: isCanadianStateCode(businessState)
      ? place(businessCity, businessState)
      : place(issuerCity, issuerState),
    matches: [...matches.values()],
    formD,
  };
}

export async function sweep(o: SweepOptions) {
  const client = new PoliteClient(o);
  const state = loadState(o.cacheDir);
  const index = buildNameIndex(o.corpus);
  const until = o.until ?? o.today;
  const lastDay = state.sec.lastCompleteDate;
  const weekAgo = addDays(o.today, -7);
  const since = {
    sec: o.since ?? (lastDay ? addDays(lastDay, 1) : weekAgo),
    gcnews: o.since ?? state.gcnews.lastRunDate ?? weekAgo,
  };
  const want = (s: RadarSource) => s.enabled && (!o.only || o.only.includes(s.id));
  const notes: string[] = [];
  const stats = {
    requests: 0,
    sec: {
      days: 0,
      indexFiles: 0,
      formD: 0,
      fetched: 0,
      canadian: 0,
      skippedKnownForeign: 0,
      stoppedEarly: false,
    },
    gcnews: { feeds: 0, items: 0, opened: 0 },
    rss: { feeds: 0, items: 0 },
    notes,
  };
  const leads: RadarLead[] = [];
  /** A lead from a news item: its text decides the relevance (`mustNameAmount`: scope words alone are not enough). */
  const addAnnouncement = (
    source: RadarSource,
    kind: RadarLead["kind"],
    item: FeedItem,
    text: { names: string; amounts: string; scope: string },
    mustNameAmount: boolean,
    department?: string,
  ) => {
    const mentions = findMentions(index, text.names);
    const amounts = extractAmounts(text.amounts);
    const inScopeWords = inScope(text.scope);
    const candidate = inScopeWords && (amounts.length > 0 || !mustNameAmount);
    leads.push({
      id: `${source.id === GC_NEWS.id ? "gcnews" : source.id}:${item.link}`,
      source: source.id,
      kind,
      relevance: mentions.length ? "existing" : candidate ? "candidate" : "low",
      date: isoDate(item.published),
      title: item.title,
      url: item.link,
      reportedName: null,
      place: null,
      matches: mentions.map((m) => ({ ...m, how: "mention" })),
      amounts,
      department,
      inScopeWords,
    });
  };

  // ---- SEC Form D
  const sweepFormD = async (seen: Set<string>) => {
    const { sec } = stats;
    const max = o.maxSecRequests ?? 2500;
    const days = weekdays(since.sec, until);
    sec.days = days.length;
    const stop = (note?: string) => {
      sec.stoppedEarly = true;
      if (note) notes.push(note);
    };
    for (const day of days) {
      const idx = await client.get(dailyIndexUrl(day), SEC_FORM_D);
      if (idx.status === 404) {
        // No index for a holiday, or not yet published for today: a later sweep reads it.
        if (day >= addDays(o.today, -1)) return notes.push(`SEC: no daily index yet for ${day}`);
        state.sec.lastCompleteDate = day;
        continue;
      }
      if (idx.error) {
        const what = idx.status ? `daily index ${day} returned ${idx.error}` : idx.error;
        return stop(`SEC: ${what}; stopped`);
      }
      sec.indexFiles++;
      const entries = parseDailyIndex(idx.text).filter((e) => FORM_D_TYPES.has(e.formType));
      sec.formD += entries.length;
      for (const { path, cik } of entries) {
        const accession = basename(path, ".txt");
        if (seen.has(accession)) continue;
        const known = state.sec.ciks[cik];
        if (known && !isCanadianStateCode(known)) {
          sec.skippedKnownForeign++;
          seen.add(accession);
          continue;
        }
        if (client.requests >= max)
          return stop(
            `SEC: request cap (${max}) reached during ${day}; the next sweep continues from there`,
          );
        const sub = await client.get(`https://www.sec.gov/Archives/${path}`, SEC_FORM_D);
        if (sub.error) {
          notes.push(`SEC: ${path}: ${sub.error} (retried next sweep)`);
          if (sub.status === 429) return stop();
          continue;
        }
        sec.fetched++;
        seen.add(accession);
        const d = parseFormDSubmission(sub.text);
        if (!d) continue;
        const code = d.businessState ?? d.issuerState;
        if (code) state.sec.ciks[cik] = code;
        if (![d.businessState, d.issuerState].some(isCanadianStateCode)) continue;
        sec.canadian++;
        leads.push(formDLead(d, index));
      }
      state.sec.lastCompleteDate = day;
      o.log?.(`SEC ${day}: ${entries.length} Form D filings, ${sec.canadian} Canadian so far`);
    }
  };

  // ---- News feeds
  /** Reads one feed. `open` handles a new item with a funding signal: "later" leaves it for the next sweep, "stop" ends the feed. */
  const sweepFeed = async (
    source: RadarSource,
    [url, label]: [string, string],
    saved: { seen: string[] },
    count: { feeds: number; items: number },
    open: (item: FeedItem, head: string) => Promise<"seen" | "later" | "stop">,
  ) => {
    const feed = await client.get(url, source);
    if (feed.error) return void notes.push(`${label}: ${feed.error}`);
    count.feeds++;
    const seen = new Set(saved.seen);
    for (const item of parseFeed(feed.text)) {
      if (!item.link || seen.has(item.link)) continue;
      count.items++;
      const head = `${item.title} ${item.summary}`;
      const outcome = FUNDING_SIGNAL.test(head) ? await open(item, head) : "seen";
      if (outcome === "stop") break;
      if (outcome === "seen") seen.add(item.link);
    }
    saved.seen = [...seen];
  };

  const sweepGovernmentNews = async (dept: string) => {
    const maxPages = o.maxPages ?? 150;
    const url = GC_NEWS.url.replace("{dept}", dept).replace("{since}", since.gcnews);
    const label = `Government news ${dept}`;
    await sweepFeed(GC_NEWS, [url, label], state.gcnews, stats.gcnews, async (item, head) => {
      if (stats.gcnews.opened >= maxPages) {
        notes.push(
          `Government news: page cap (${maxPages}) reached; the rest wait for the next sweep`,
        );
        return "stop";
      }
      const page = await client.get(item.link, GC_NEWS);
      if (page.error) {
        notes.push(`Government news page ${item.link}: ${page.error}`);
        return "later";
      }
      stats.gcnews.opened++;
      // The main content of a canada.ca page, or the whole page.
      const body = visibleText(/<main\b[\s\S]*?<\/main>/i.exec(page.text)?.[0] ?? page.text);
      const text = { names: `${item.title} ${body}`, amounts: body, scope: `${head} ${body}` };
      const department = item.author ?? dept;
      addAnnouncement(GC_NEWS, "government_announcement", item, text, true, department);
      return "seen";
    });
  };

  if (want(SEC_FORM_D)) {
    const seen = new Set(state.sec.seen);
    await sweepFormD(seen);
    state.sec.seen = [...seen];
  }
  if (want(GC_NEWS)) {
    for (const dept of GC_NEWS.departments) await sweepGovernmentNews(dept);
    state.gcnews.lastRunDate = o.today;
  }
  // Off unless enabled in sources.ts.
  for (const src of RSS_SOURCES.filter(want)) {
    const saved = (state.rss[src.id] ??= { seen: [] });
    await sweepFeed(src, [src.url, src.label], saved, stats.rss, async (item, head) => {
      addAnnouncement(src, "news", item, { names: head, amounts: head, scope: head }, false);
      return "seen";
    });
  }

  // ---- Flag new Form D filers that already have federal defence or space rows
  const filers = leads.filter((l) => l.kind === "private_round" && l.relevance === "candidate");
  if (filers.length && o.federalIndexFile) {
    const names = filers.map((l) => l.reportedName!);
    const rows = await federalRowsFor(o.federalIndexFile, names);
    for (const l of filers) l.federal = rows.get(l.reportedName!) ?? null;
  }

  stats.requests = client.requests;
  // UTC time of day keeps two sweeps on one day apart.
  const time = new Date((o.now ?? Date.now)()).toISOString().slice(11, 16).replace(":", "");
  const stamp = `${o.today}T${time}Z`;
  const found = { since, until, stats, leads: sortLeads(leads) };
  const markdown = renderLeadsMarkdown(found, stamp);
  if (o.dryRun) return { ...found, dir: null, markdown };
  const dir = join(o.cacheDir, "radar", stamp);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "leads.json"), {
    format: "candef-radar-leads",
    version: 1,
    stamp,
    ...found,
  });
  writeFileSync(join(dir, "leads.md"), markdown);
  state.sweeps.push({ at: stamp, since: since.sec, until, leads: leads.length, dir });
  saveState(o.cacheDir, state);
  return { ...found, dir, markdown };
}
type SweepFindings = Omit<Awaited<ReturnType<typeof sweep>>, "dir" | "markdown">;

function sortLeads(leads: RadarLead[]): RadarLead[] {
  const rank: Relevance[] = ["existing", "candidate", "low", "fund"];
  const federal = ({ federal: f }: RadarLead) =>
    f ? f.dndContractValue + f.csaValue + f.grantValue : -1;
  /** "Indefinite" and blanks sort as 0. */
  const sold = ({ formD }: RadarLead) => Number(/^\d+$/.exec(formD?.totalAmountSold ?? "") ?? 0);
  return leads.sort(
    (a, b) =>
      rank.indexOf(a.relevance) - rank.indexOf(b.relevance) ||
      federal(b) - federal(a) ||
      sold(b) - sold(a) ||
      (b.date ?? "").localeCompare(a.date ?? ""),
  );
}

// ---- Lead list (markdown) -----------------------------------------------------------------------

const cell = (s: string | null | undefined) =>
  (s ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** A markdown table, or the `none` lines when there are no rows. */
function table(header: string, rows: string[][], none: string[] = []): string[] {
  if (!rows.length) return none;
  const rule = header.split("|").map(() => "---");
  return [header, ...[rule, ...rows].map((r) => r.join(" | "))].map((r) => `| ${r} |`);
}

function usd(v: string | null): string {
  if (!v) return "?";
  return /^\d+$/.test(v) ? `$${Number(v).toLocaleString("en-US")}` : v;
}

/** null: looked up in the lead index and not found; undefined: not looked up (no index file). */
function federalCell(f: FederalRows | null | undefined): string {
  if (f === undefined) return "not checked";
  if (f === null) return "none found in the index";
  const m = (n: number) => `${(n / 1e6).toFixed(2)}M`;
  return `tier ${f.tier}; DND contracts ${m(f.dndContractValue)}, CSA ${m(f.csaValue)}, grants ${m(f.grantValue)} (index, not verified)`;
}

type Round = RadarLead & Required<Pick<RadarLead, "formD">>;

function renderLeadsMarkdown(r: SweepFindings, stamp: string): string {
  const rounds = (relevance: Relevance) =>
    r.leads.filter((l): l is Round => !!l.formD && l.relevance === relevance);
  const sold = ({ formD }: Round) =>
    `${usd(formD.totalAmountSold)} of ${usd(formD.totalOfferingAmount)}`;
  const announcements = (relevance: Relevance) =>
    (["government_announcement", "news"] as const).flatMap((kind) =>
      r.leads.filter((l) => l.kind === kind && l.relevance === relevance),
    );
  const companies = (l: RadarLead) =>
    cell(l.matches.map((m) => `${m.name} (${m.slug})`).join("; "));
  const linked = (l: RadarLead) => `[${cell(l.title)}](${l.url})`;
  const amounts = (l: RadarLead) => cell(l.amounts?.join(", "));

  const [ourRounds, newRounds] = [rounds("existing"), rounds("candidate")];
  const [ourNews, newNews] = [announcements("existing"), announcements("candidate")];
  const { sec, gcnews, rss, notes, requests } = r.stats;
  return [
    `# Rounds radar, sweep ${stamp}`,
    "",
    "Internal. **Leads only: nothing here is evidence.** For each lead, follow docs/RADAR.md section 3 (read the primary source, then record). Kept in research-cache/ (never committed).",
    "",
    `Window: Form D from ${r.since.sec}, government news from ${r.since.gcnews}, to ${r.until}. Requests made: ${requests}.`,
    "",
    `## 1. Private rounds at companies already in CANDEF (${ourRounds.length})`,
    "",
    ...table(
      "Filed | CANDEF company | Filer as reported | Place | Sold of offered (USD, as filed) | First sale | Securities | Form D",
      ourRounds.map((l) => [
        cell(l.date),
        companies(l),
        cell(l.reportedName),
        cell(l.place),
        sold(l),
        cell(l.formD.firstSaleYetToOccur ? "yet to occur" : l.formD.dateOfFirstSale),
        cell(l.formD.securities.join(", ")),
        `[${l.formD.submissionType}${l.formD.isAmendment ? " (amendment)" : ""}](${l.url})`,
      ]),
      ["None this sweep."],
    ),
    "",
    `## 2. Announcements naming CANDEF companies (${ourNews.length})`,
    "",
    ...table(
      "Date | Announcement | Companies named (mention: confirm the entity) | Amounts in text",
      ourNews.map((l) => [cell(l.date), linked(l), companies(l), amounts(l)]),
      ["None this sweep."],
    ),
    "",
    `## 3. New Canadian companies with private rounds (${newRounds.length} candidates)`,
    "",
    "Not in CANDEF. Candidates for a future batch only after the scope check (defence, security, space or dual-use, P-01). Filers with federal defence or space rows are listed first.",
    "",
    ...table(
      "Filed | Filer | Place | Industry (as filed) | Sold of offered (USD) | Federal rows | Form D",
      newRounds.map((l) => [
        cell(l.date),
        cell(l.reportedName),
        cell(l.place),
        cell(l.formD.industryGroup),
        sold(l),
        cell(federalCell(l.federal)),
        `[${l.formD.submissionType}](${l.url})`,
      ]),
    ),
    "",
    `## 4. Funding announcements in scope, no CANDEF company named (${newNews.length})`,
    "",
    ...table(
      "Date | Announcement | From | Amounts in text",
      newNews.map((l) => [cell(l.date), linked(l), cell(l.department ?? l.source), amounts(l)]),
    ),
    "",
    "## 5. Not listed (details in leads.json)",
    "",
    `- Canadian Form D filings by pooled investment funds: ${rounds("fund").length}.`,
    `- Canadian Form D filings in other industries (real estate, finance, mining, health care, retail and similar): ${rounds("low").length}.`,
    `- Announcements opened without scope words or amounts: ${announcements("low").length}.`,
    "",
    "## Run notes",
    "",
    `- SEC: ${sec.days} weekday(s), ${sec.indexFiles} daily index file(s), ${sec.formD} Form D filings, ${sec.fetched} submissions read, ${sec.skippedKnownForeign} skipped (filer known to be outside Canada), ${sec.canadian} Canadian.${sec.stoppedEarly ? " **Stopped early; the next sweep continues.**" : ""}`,
    `- Government of Canada news: ${gcnews.feeds} feed(s), ${gcnews.items} new item(s), ${gcnews.opened} release(s) opened.`,
    `- News feeds: ${rss.feeds} feed(s), ${rss.items} item(s).`,
    ...notes.map((n) => `- ${n}`),
    "",
  ].join("\n");
}
