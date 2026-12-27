/**
 * Semantic review report (M3-B4): one self-contained HTML page per review session, written to
 * research-cache/reports/ (never Git). It shows every PROPOSED record by entity with its value,
 * evidence (source tier, publisher, link, locator, local capture), automated checks, and the exact
 * `candef review` ID to approve it. Excerpts are not copied in: the reviewer opens the capture.
 */
import { constants } from "node:buffer";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  Agreement,
  AgreementParty,
  Assertion,
  Corpus,
  Disclosure,
  DisclosureRow,
  Evidence,
  FinancingRound,
  Participation,
} from "../../src/domain/schema/corpus";
import { decodeGovLocator, type DepartmentLookup } from "../../src/domain/locator";
import { compile } from "../compile/compile";
import { FactIndex } from "../compile/facts";
import { visibleText } from "./capture";
import { researchGates } from "./gates";
import { loadResearchCorpus } from "./load";
import { proposedRecords } from "./records";
import { approvableRecords } from "./review";

export const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** `<li>` items from ready-made HTML. */
export const items = (html: string[]) => html.map((h) => `<li>${h}</li>`).join("");

const short = (v: unknown) => {
  const t = typeof v === "string" ? v : JSON.stringify(v);
  return t.length > 220 ? `${t.slice(0, 220)}…` : t;
};

const normalize = (t: string) =>
  t
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s{2,}|[^\S ]/g, " ") // leaves single spaces alone: seconds saved on a 100 MB file
    .toLowerCase();

const captureText = new Map<string, string | null>();
/** Normalized visible text of a capture in research-cache/, or null if unreadable. */
function readCapture(path: string): string | null {
  if (!captureText.has(path)) {
    let text: string | null = null;
    try {
      // The full government files do not fit in one string: skip them without reading gigabytes.
      if (statSync(path).size < constants.MAX_STRING_LENGTH) {
        const raw = readFileSync(path, "utf8");
        text = normalize(/\.html?$/i.test(path) ? visibleText(raw) : raw);
      }
    } catch {
      // Missing or unreadable: the page says so next to the link.
    }
    captureText.set(path, text);
  }
  return captureText.get(path)!;
}

/** Strings a reviewer would expect to see in the source for this value. */
export function needlesFor(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  const { city, value: identifier } = (value ?? {}) as Record<string, unknown>;
  if (typeof city === "string") return [city];
  return typeof identifier === "string" ? [identifier] : [];
}

export const roundNeedles = (r: FinancingRound): string[] => [
  ...(r.roundLabelAsStated ? [r.roundLabelAsStated] : []),
  ...r.disclosures.map((d) => d.amount.asStated).filter((t) => /\d/.test(t)),
];

/** Whether the saved copy contains the value, as a note after the capture link. */
function captureCheck(path: string, needles: string[]): string {
  if (!needles.length) return "";
  const text = readCapture(path);
  if (text === null) return ` · <span class="warn">capture unreadable</span>`;
  const wanted = needles.filter((n) => n.trim().length >= 2);
  if (!wanted.length) return "";
  return wanted.every((n) => text.includes(normalize(n)))
    ? ` · <span class="ok">value found in capture</span>`
    : ` · <span class="bad">value NOT found in capture: check the locator</span>`;
}

/** Government row locators read as labelled fields; the stored locator text is unchanged. */
function locatorHtml(locator: string, departments?: DepartmentLookup): string {
  const d = decodeGovLocator(locator, departments);
  if (!d) return `locator “${esc(locator)}”`;
  const fields = d.fields.map((f) => `${esc(f.label)}: <b>${esc(f.value)}</b>`).join(" · ");
  const sha = d.fingerprint
    ? ` <details style="display:inline"><summary>row fingerprint</summary><code>${esc(d.fingerprint)}</code></details>`
    : "";
  return `row ${fields}${sha}`;
}

/** Lists evidence with its source, locator and saved copy, checking each copy for the needles. */
export function evidenceLister(corpus: Corpus, cacheDir: string, departments?: DepartmentLookup) {
  const sources = new Map(corpus.sources.map((s) => [s.id, s]));
  const item = (e: Evidence, needles: string[]) => {
    const s = sources.get(e.sourceId);
    if (!s) return `<li class="bad">unknown source ${esc(e.sourceId)}</li>`;
    const cap = s.captures?.find((c) => c.id === e.captureId) ?? s.captures?.at(-1);
    let copy = `<span class="warn">no capture</span>`;
    if (cap) {
      const path = join(cacheDir, cap.path);
      copy = `<a href="${esc(pathToFileURL(path).href)}">capture ${esc(cap.retrievedAt.slice(0, 10))}</a>${captureCheck(path, needles)}`;
    }
    return `<li><b>${esc(s.tier)}</b> ${esc(s.publisher)}: <a href="${esc(s.url)}">${esc(s.title)}</a> · ${locatorHtml(e.locator, departments)} (${esc(e.locatorQuality)}) · ${copy}</li>`;
  };
  return (evidence: Evidence[], needles: string[] = []): string =>
    evidence.length
      ? `<ul class="ev">${evidence.map((e) => item(e, needles)).join("")}</ul>`
      : `<span class="bad">no evidence</span>`;
}

const STYLE = `
body{font:14px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1100px;padding:24px;color:#1b2430;background:#fff}
h1{font-size:22px}h2{font-size:18px;margin-top:32px;border-bottom:1px solid #ccd3db}h3{font-size:15px;margin:18px 0 6px}
table{border-collapse:collapse;width:100%;margin:6px 0}td,th{border:1px solid #dde2e8;padding:6px 8px;vertical-align:top;text-align:left}th{background:#f3f5f8}
code{font:12px ui-monospace,monospace;background:#f3f5f8;padding:1px 4px;border-radius:3px}.ev{margin:0;padding-left:16px}
.bad{color:#a8231c;font-weight:600}.warn{color:#8a5a00}.ok{color:#1d6b35}.note{background:#fff8e6;border:1px solid #ecd9a6;padding:10px 12px;border-radius:6px}
`;

const page = (today: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CANDEF review report ${esc(today)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

/** One row per record; each column turns the record into ready-made HTML. */
function table<T>(records: T[], columns: Record<string, (record: T) => string>): string {
  const head = Object.keys(columns).map((h) => `<th>${h}</th>`);
  const rows = records.map((r) => Object.values(columns).map((cell) => `<td>${cell(r)}</td>`));
  return `<table>${[head, ...rows].map((cells) => `<tr>${cells.join("")}</tr>`).join("")}</table>`;
}

const listCell = (html: string[]) => `<ul class="ev">${items(html)}</ul>`;
const code = (text: string) => `<code>${esc(text)}</code>`;

export const participant = (p: Participation) => `${esc(p.reportedName)} (${esc(p.role)})`;
const disclosure = ({ date, kind, amount, amountBasis }: Disclosure) =>
  `${esc(date)} ${esc(kind)}: ${esc(amount.asStated)} (${esc(amount.currency)}, ${esc(amountBasis)})`;
const party = (p: AgreementParty) =>
  `${esc(p.role)}: ${esc(p.reportedName)} (${esc(p.evidenceStrength)})`;
const amountRow = ({ reportingPeriod, totalValue, amendmentValue }: DisclosureRow) =>
  `${esc(reportingPeriod)}: total ${esc(totalValue ?? "not stated")}${amendmentValue ? ` (Δ ${esc(amendmentValue)})` : ""}`;

export function buildReviewReport(
  root: string,
  { today, cacheDir }: { today: string; cacheDir: string },
): string {
  const { corpus, issues, origins } = loadResearchCorpus(root);
  if (!corpus) {
    const list = issues.map((i) => `${code(`${i.file}:${i.path}`)} ${esc(i.message)}`);
    return page(today, `<h1>Review report: corpus does not load</h1><ul>${items(list)}</ul>`);
  }
  const facts = new FactIndex(corpus, today);
  const evidence = evidenceLister(corpus, resolve(cacheDir));
  const approvable = approvableRecords(corpus, today);
  const proposed = proposedRecords(corpus);
  const { failures, quality, snapshot } = compile(corpus, { today });
  const gates = [...researchGates(corpus, root), ...failures];
  const flag = (style: string, name: string, f: { message: string; ids: string[] }) =>
    `<li class="${style}">[${esc(name)}] ${esc(f.message)}: ${esc(f.ids.join(", "))}</li>`;
  const flags = (list: string[], none: string) =>
    list.length ? `<ul>${list.join("")}</ul>` : `<p class="ok">${none}</p>`;

  /** Before → after: the value a reader sees today for this field, if any. */
  const published = (a: Assertion) => {
    const { state, value, alternatives } = facts.fact(a.subjectId, a.predicate);
    if (state === "verified") return esc(short(value));
    if (state === "disputed")
      return `<span class="warn">disputed: ${esc(alternatives?.map((x) => short(x.value)).join(" | "))}</span>`;
    return `<small>${esc(state.replace("_", " "))}</small>`;
  };
  const roundHtml = (r: FinancingRound) =>
    `<h3>Round: ${esc(r.roundLabelAsStated ?? r.stage ?? "unlabelled")} (${esc(r.eventState)})</h3>` +
    table([r], {
      Disclosures: () => listCell(r.disclosures.map(disclosure)),
      Participants: () => listCell(r.participations.map(participant)),
      Evidence: () => evidence(r.evidence, roundNeedles(r)),
      Approve: () => `${code(r.id)}<br><small>includes its disclosures and participants</small>`,
    });
  const agreementHtml = (g: Agreement) =>
    `<h3>${esc(g.family)}: ${esc(g.title)}</h3>` +
    table([g], {
      Parties: () => listCell(g.parties.map(party)),
      "Disclosure rows (cumulative)": () => listCell(g.disclosureRows.map(amountRow)),
      Evidence: () => evidence(g.evidence),
      Approve: () => code(g.id),
    });
  const factsHtml = (list: Assertion[]) =>
    `<h3>Facts</h3>` +
    table(list, {
      Field: (a) =>
        `${esc(a.predicate)}${a.supersedes ? `<br><small>supersedes ${esc(a.supersedes)}</small>` : ""}`,
      "Currently published": published,
      "Proposed value": (a) => esc(short(a.value)),
      Evidence: (a) => evidence(a.evidence, needlesFor(a.value)),
      Checks: (a) =>
        facts.meetsEvidenceRule(a)
          ? '<span class="ok">evidence rule passes</span>'
          : '<span class="bad">fails evidence rule: approval would publish nothing</span>',
      Approve: (a) => code(a.id),
    });

  const sections: string[] = [];
  for (const org of [...corpus.organizations].sort((a, b) => a.name.localeCompare(b.name))) {
    const orgFacts: Assertion[] = [];
    const others: string[] = [];
    for (const { kind, record } of proposed) {
      if (kind === "assertion" && record.subjectId === org.id) orgFacts.push(record);
      if (kind === "round" && record.companyId === org.id) others.push(roundHtml(record));
      const received = (p: AgreementParty) =>
        p.orgId === org.id && p.role !== "buyer" && p.role !== "funder";
      if (kind === "agreement" && record.parties.some(received)) others.push(agreementHtml(record));
    }
    if (!orgFacts.length && !others.length) continue;
    const ids = approvable.filter((r) => r.orgs.includes(org.id)).map((r) => r.id);
    sections.push(
      `<h2>${esc(org.name)} <small>(${esc(org.kind)}, ${code(org.id)}, ${esc(origins.get(org.id)?.file)})</small></h2>`,
      ids.length
        ? `<p class="note">After checking every record below against its source: <code>npm run candef -- review --org ${esc(org.slug)}</code> (approves the ${ids.length} record(s) that pass their evidence rule: ${esc(ids.join(", "))}).</p>`
        : `<p class="warn">No record here can be approved as it stands (missing evidence or failing evidence rules).</p>`,
      ...(orgFacts.length ? [factsHtml(orgFacts)] : []),
      ...others,
    );
  }

  const body = [
    "",
    `<h1>CANDEF review report, ${esc(today)}</h1>`,
    `<p class="note">Nothing on this page is approved. Approve a record only after opening its source or capture and confirming the value at the locator. Approve with <code>npm run candef -- review &lt;id&gt;</code> in your own terminal (owner only).</p>`,
    `<p>${corpus.organizations.length} organizations · ${corpus.sources.length} sources · <b>${proposed.length}</b> proposed records · ${snapshot?.coverage.inUniverse ?? 0} companies currently published.</p>`,
    `<h2>Build gates</h2>`,
    flags(
      gates.map((g) => flag("bad", g.gate, g)),
      "All gates pass.",
    ),
    `<h2>Data-quality flags</h2>`,
    flags(
      quality.map((q) => flag("warn", q.check, q)),
      "None.",
    ),
    ...sections,
    `<h2>Sources and recorded permissions</h2><p>unknown = denied. Only a human records permissions, after reading the site's terms.</p>` +
      table(corpus.sources, {
        Source: (s) => `<a href="${esc(s.url)}">${esc(s.title)}</a><br>${code(s.id)}`,
        Tier: (s) => esc(s.tier),
        capture: (s) => s.permissions?.capture ?? "unknown",
        quote: (s) => s.permissions?.quoteInternal ?? "unknown",
        redistribute: (s) => s.permissions?.redistributeExcerpt ?? "unknown",
        automated: (s) => s.permissions?.automatedCollection ?? "unknown",
        Captures: (s) => String(s.captures?.length ?? 0),
        Availability: (s) => s.availability ?? "unknown",
      }),
  ];
  return page(today, body.join("\n"));
}
