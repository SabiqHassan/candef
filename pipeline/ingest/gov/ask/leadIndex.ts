/**
 * Lead index of grant-ask: one row per company, built from the company profiles and the triage
 * verdicts. It adds three things the triage does not give: a tier (how strong the defence, space or
 * security link is, by fixed rules on government rows, never by company name), keyword tags with
 * their evidence rows, and the counts a reader filters on (first appearance, first-time grant
 * recipient, totals).
 *
 * Deterministic: the same inputs give the same output. Leads only: nothing here is a verified fact,
 * and nothing is written under research/.
 *
 * Tiers (docs/LEADS_SEARCH_HANDOFF.md §3):
 *   A  a defence, space or security link by rule (structured signal, STRONG contract category,
 *      MEDIUM category from National Defence / Space Agency with size or breadth, or defence text)
 *   B  National Defence or Canadian Space Agency supplier only
 *   C  public-safety supplier only (RCMP, Correctional Service, CBSA, Public Safety, CSIS)
 *   D  judge-only lead (the judge said yes or unsure, no rule evidence)
 *   out  everything else
 * A company with an A rule that the judge said "no" to is still A (judgeSaidNo); nothing is subtracted.
 */
import { once } from "node:events";
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";
import type { LeadLine } from "../../../../src/domain/leads/search";
import { unique } from "../util";
import { DEFENCE_DEPARTMENTS, type CompanyProfile } from "./profiles";
import { DEFENCE_PROGRAMME_NAMES, isKnown, type KnownNumbers } from "./signals";
import { defenceTextMatch, tagLines } from "./tags";
import type { TriageRecord } from "./triage";
import { readJsonl, tally } from "./util";

type Tier = "A" | "B" | "C" | "D" | "out";

interface TierEvidence {
  rule: string;
  /** Index into the company's profile lines; null for company-level rules (a known CANDEF organization). */
  line: number | null;
  detail?: string;
}

/** What the index keeps of a triage record. */
export type TriageInfo = Pick<TriageRecord, "verdict" | "reason" | "judge" | "status">;

// ---- Contract categories ------------------------------------------------------------------------

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

/** STRONG categories: a contract in one of these is a defence, space or security link on its own. */
const STRONG_CATEGORY = [
  /(?<!non-)(?<!non )\bmilitary\b/,
  /\b(?:combat|radar|sonar|electronic warfare|night vision|uninhabited|unmanned|uav)\b/,
  /\b(?:satellites?|spacecraft|helicopters?|armou?r(?:ed)?|ballistic|simulators?)\b|\bairframe/,
  /\b(?:cbrn|chemical warfare|chemical\/biological studies|r&d|emanation control|cryptologic)\b/,
  /\bsecurity control systems\b|logistics support services \(transportation and defence\)/,
  // Parts, engines, accessories or the aircraft itself, but not a hire, fuel, tyres or de-icing.
  /^(?!.*\b(?:rental|charter|chartered|lease|leases|fuel|tires|de-?icing)\b).*(?<!non-)(?<!except )\baircraft\b/,
];

/**
 * Weapon and explosive categories are applied loosely by civilian departments (a fisheries lab
 * order filed as "Weapons (including parts)"), so they count only when a defence or police buyer
 * placed the contract. The other STRONG categories (radar, satellites, military R&D...) count from any buyer.
 */
const WEAPON_CATEGORY =
  /\b(?:weapons?|ammunition|munitions?|ordnance|armaments?|missiles?|explosives?|fire control|guided)\b/;

/**
 * Categories that identify defence equipment only when National Defence or the Space Agency is the
 * buyer (the same words are ordinary office purchases elsewhere). A single contract is enough.
 */
const DEFENCE_BUYER_CATEGORY =
  /radio and television communications? equipment, except airborne|electrical and electronic assemblies; boards, cards/;

/** MEDIUM categories (National Defence / Space Agency contracts only): group name -> pattern. */
const MEDIUM_CATEGORY: Record<string, RegExp> = {
  comms: /\bradio\b|communications\/networking|communications equipment/,
  electronics:
    /electronic(?:s| or electrical)? assembl|electrical (?:or|and) electronic assembl|electronic components/,
  measuring: /electrical and electronic measuring|\boscilloscopes?\b|\bamplifiers?\b/,
  cameras: /high[- ]speed|instrumentation camera/,
  optics: /optical instrument|optical sighting/,
  navigation: /\bnavigation/,
  marine: /\bships?\b|\bboats?\b|marine equipment/,
  engineering: /engineering and technical services|\bengineering services\b/,
  scientific: /scientific (?:services|consultants)|research contracts/,
  protection: /\bprotection services\b/,
};

const PUBLIC_SAFETY_ORGS = new Set(["rcmp-grc", "csc-scc", "cbsa-asfc", "ps-sp", "csis-scrs"]);

export function isStrongCategory(category: string, ownerOrg: string): boolean {
  const c = norm(category);
  const securityBuyer = DEFENCE_DEPARTMENTS.has(ownerOrg) || PUBLIC_SAFETY_ORGS.has(ownerOrg);
  return STRONG_CATEGORY.some((re) => re.test(c)) || (securityBuyer && WEAPON_CATEGORY.test(c));
}

export function mediumGroup(category: string): string | null {
  const c = norm(category);
  return Object.entries(MEDIUM_CATEGORY).find(([, pattern]) => pattern.test(c))?.[0] ?? null;
}

// ---- Tier rules ---------------------------------------------------------------------------------

/** Medium-category rule thresholds. */
const MEDIUM_MIN_VALUE = 100_000;
const MEDIUM_MIN_GROUPS = 2;
/** Rule 5: total of all National Defence contracts (CA$) that counts as a defence relationship on its own. */
const LARGE_DND_TOTAL = 10_000_000;

type RowEvidence = Omit<TierEvidence, "line">;

/** Rule 1 for one row: a structured signal other than a plain National Defence contract. */
function grantRule(l: LeadLine): RowEvidence | false {
  if (l.kind !== "grant") return false;
  if (l.ownerOrg === "dnd-mdn") return { rule: "1:national-defence-grant" };
  if (l.ownerOrg === "csa-asc") return { rule: "1:space-agency-grant" };
  const detail = l.programme;
  return DEFENCE_PROGRAMME_NAMES.test(detail) && { rule: "1:defence-programme", detail };
}

export function assignTier(
  p: CompanyProfile,
  triage: TriageInfo | null,
  known?: KnownNumbers,
): { tier: Tier; evidence: TierEvidence[]; judgeSaidNo: boolean } {
  /** The rows a rule fires on. */
  const cite = (rule: (l: LeadLine) => RowEvidence | false): TierEvidence[] =>
    p.lines.flatMap((l, line) => {
      const found = rule(l);
      return found ? [{ rule: found.rule, line, detail: found.detail }] : [];
    });
  const boughtBy = (l: LeadLine, orgs: Set<string>) =>
    l.kind === "contract" && orgs.has(l.ownerOrg);

  // Rule 3 needs size or breadth.
  const medium = p.lines.filter(
    (l) => boughtBy(l, DEFENCE_DEPARTMENTS) && mediumGroup(l.description),
  );
  const enough =
    medium.reduce((s, l) => s + l.value, 0) >= MEDIUM_MIN_VALUE ||
    new Set(medium.map((l) => mediumGroup(l.description))).size >= MEDIUM_MIN_GROUPS;

  // Every rule that fires, in rule order.
  const strong: TierEvidence[] = [
    ...(isKnown(p, known) ? [{ rule: "1:candef-organization", line: null }] : []),
    ...cite(grantRule),
    ...cite(
      ({ kind, ownerOrg, description: detail }) =>
        kind === "contract" &&
        isStrongCategory(detail, ownerOrg) && { rule: "2:strong-category", detail },
    ),
    ...cite(
      (l) =>
        boughtBy(l, DEFENCE_DEPARTMENTS) &&
        DEFENCE_BUYER_CATEGORY.test(norm(l.description)) && {
          rule: "2:defence-buyer-category",
          detail: l.description,
        },
    ),
    ...cite(
      (l) => enough && medium.includes(l) && { rule: "3:medium-category", detail: l.description },
    ),
    ...(p.dndContractValue >= LARGE_DND_TOTAL
      ? [{ rule: "5:large-defence-total", line: null, detail: String(p.dndContractValue) }]
      : []),
    ...cite((l) => {
      const text = [l.title, l.description, l.programme].filter(Boolean).join(" | ");
      const detail = defenceTextMatch(text);
      return detail !== null && { rule: "4:defence-text", detail };
    }),
  ];
  const judgeSaidNo = triage?.verdict === "no";
  if (strong.length) return { tier: "A", evidence: strong, judgeSaidNo };

  const defence = cite((l) => boughtBy(l, DEFENCE_DEPARTMENTS) && { rule: "B:defence-supplier" });
  if (defence.length || p.dndContractValue > 0)
    return { tier: "B", evidence: defence, judgeSaidNo };
  if (!triage || judgeSaidNo) return { tier: "out", evidence: [], judgeSaidNo: false };
  const safety = cite(
    (l) => boughtBy(l, PUBLIC_SAFETY_ORGS) && { rule: "C:public-safety-supplier" },
  );
  return safety.length
    ? { tier: "C", evidence: safety, judgeSaidNo }
    : { tier: "D", evidence: [{ rule: "D:judge-only", line: null }], judgeSaidNo };
}

// ---- Row building -------------------------------------------------------------------------------

const SIGNAL_LABELS: Record<string, string> = {
  "1:candef-organization": "already a CANDEF organization",
  "1:national-defence-grant": "National Defence grant or contribution",
  "1:space-agency-grant": "Canadian Space Agency grant",
};

const distinct = (xs: string[]) => unique(xs.filter(Boolean));

export function buildLeadRow(
  p: CompanyProfile,
  triage: TriageInfo | null,
  known: KnownNumbers | undefined,
  /** Position of the profile in profiles.jsonl, for reading the full profile back. */
  offset: { profileOffset: number; profileLength: number },
) {
  const { tier, evidence, judgeSaidNo } = assignTier(p, triage, known);
  const tagEvidence = tagLines(p.lines);
  const grantDates = p.lines.filter((l) => l.kind === "grant").map((l) => l.date);
  // The profile stores at most a dozen rows, so the first grant date is known only when all grant
  // rows are stored (or the company has no contracts, so its first date is its first grant date).
  let firstGrantDate: string | null = null;
  if (p.grantCount && !p.contractCount) firstGrantDate = p.firstDate;
  else if (grantDates.length === p.grantCount)
    firstGrantDate = grantDates.filter(Boolean).sort()[0] ?? null;
  const spaceAgency = p.lines.filter((l) => l.ownerOrg === "csa-asc");
  return {
    key: p.key,
    name: p.name,
    otherNames: p.otherNames,
    businessNumber: p.businessNumber,
    cities: p.cities,
    provinces: p.provinces,
    /** First and last appearance in government data. NOT the founding date. */
    firstDate: p.firstDate,
    lastDate: p.lastDate,
    firstGrantDate,
    /** Distinct grant agreements (amendments collapsed). */
    grantAgreements: p.grantCount,
    grantCount: p.grantCount,
    contractCount: p.contractCount,
    grantValue: p.grantValue,
    contractValue: p.contractValue,
    dndContractValue: p.dndContractValue,
    /** Space Agency money in the stored rows (a lower bound when the profile has more rows than are stored). */
    csaValue: Math.round(spaceAgency.reduce((s, l) => s + l.value, 0)),
    departments: distinct(p.lines.map((l) => l.department)),
    programmes: distinct(p.lines.map((l) => l.programme)),
    verdict: triage?.verdict ?? null,
    reason: triage?.reason ?? "",
    judge: triage?.judge ?? "",
    status: triage?.status ?? "",
    /** Structured signals as plain labels (for display). */
    signals: distinct(
      evidence
        .filter((e) => e.rule.startsWith("1:"))
        .map((e) => SIGNAL_LABELS[e.rule] ?? `defence programme: ${e.detail}`),
    ).slice(0, 4),
    tier,
    tierEvidence: evidence,
    judgeSaidNo,
    tags: tagEvidence.map((e) => e.tag),
    tagEvidence,
    firstTimeGrantRecipient: p.grantCount === 1,
    /** Indices of the stored profile lines: a claim cites {key, line}. */
    sourceLines: [...p.lines.keys()],
    ...offset,
  };
}
export type LeadRow = ReturnType<typeof buildLeadRow>;

/**
 * Streams profiles.jsonl and writes leads.jsonl (every company) and search.jsonl (companies that are
 * not tier "out", with their stored rows, which the search reads), plus summary.json.
 */
export async function buildIndex(opts: {
  profilesPath: string;
  triagePath: string;
  outDir: string;
  known?: KnownNumbers;
}) {
  const triage = new Map((await readJsonl<TriageRecord>(opts.triagePath)).map((r) => [r.key, r]));
  await mkdir(opts.outDir, { recursive: true });
  const leads = createWriteStream(join(opts.outDir, "leads.jsonl"));
  const search = createWriteStream(join(opts.outDir, "search.jsonl"));
  const write = async (to: WriteStream, row: object) => {
    if (!to.write(`${JSON.stringify(row)}\n`)) await once(to, "drain");
  };
  const summary = {
    total: 0,
    byTier: { A: 0, B: 0, C: 0, D: 0, out: 0 },
    byTag: {},
    byProvince: {},
    byJudge: {},
    judgeSaidNoInA: 0,
    byTierRule: {},
    firstTimeGrantRecipients: 0,
  };
  let profileOffset = 0;
  for await (const line of createInterface({ input: createReadStream(opts.profilesPath) })) {
    const profileLength = Buffer.byteLength(line);
    if (!line.trim()) {
      profileOffset += profileLength + 1;
      continue;
    }
    const p = JSON.parse(line) as CompanyProfile;
    const row = buildLeadRow(p, triage.get(p.key) ?? null, opts.known, {
      profileOffset,
      profileLength,
    });
    profileOffset += profileLength + 1; // profiles.jsonl is written with "\n" line ends
    await write(leads, row);
    if (row.tier !== "out") await write(search, { ...row, lines: p.lines });

    summary.total++;
    summary.byTier[row.tier]++;
    tally(summary.byTag, row.tags);
    tally(summary.byProvince, row.provinces.length ? row.provinces : ["?"]);
    tally(summary.byJudge, [row.judge || "none"]);
    tally(summary.byTierRule, new Set(row.tierEvidence.map((e) => e.rule)));
    if (row.tier === "A" && row.judgeSaidNo) summary.judgeSaidNoInA++;
    if (row.firstTimeGrantRecipient) summary.firstTimeGrantRecipients++;
  }
  await Promise.all([finished(leads.end()), finished(search.end())]);
  await writeFile(join(opts.outDir, "summary.json"), JSON.stringify(summary, null, 2));
  return summary;
}
