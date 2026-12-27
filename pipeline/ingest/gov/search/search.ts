/**
 * Grant search, candidate stage (owner design 2026-10-16; no AI here). One streaming pass over the
 * Treasury Board grants and contributions file answers several queries at once. Everything it
 * returns is a lead for a person to check, never evidence, and it writes nothing under research/.
 *
 * Rules: individuals (recipient_type P) are skipped entirely; by default only for-profit rows (F)
 * in Canada (or with no country stated) are candidates; an agreement is the set of rows sharing
 * department and reference number, valued at its original row (amendment 0), never the amendments;
 * a recipient's first federal grant is the earliest start date of any of its non-individual rows in
 * the whole file, looked up by business number root and by normalized legal name (the earlier
 * wins); the recipient's own name is removed from titles before matching (some programmes title an
 * agreement with the company name); title and programme matches rank above description-only ones.
 */
import { append } from "../../../../src/domain/collections";
import { nameKey, businessNumberRoot, postalFsa } from "../../../research/names";
import { readCsv } from "../csv";
import { rowLocator } from "../locators";
import { isIndividual, sourceColumns, toGrantRow, type Cells, type GrantRow } from "../tbs";
import { earliest, increment, unique } from "../util";
import { TOPICS } from "./synonyms";

/** Lower case, accents and typographic apostrophes removed, whitespace collapsed. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-word alternation; `*` after a word allows any word ending ("aeronef* sans pilote"). */
export function termPattern(terms: string[]): RegExp | null {
  const parts = unique(terms.map(fold).filter(Boolean))
    .sort((a, b) => b.length - a.length || a.localeCompare(b))
    .map((t) => t.split("*").map(escape).join("[\\p{L}\\p{N}'-]*"));
  return parts.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])`, "gu")
    : null;
}

interface Filters {
  /** Recipient's first federal grant (whole file) on or after this date (YYYY-MM-DD). */
  firstSince?: string;
  /** Agreement start on or after this date. */
  startSince?: string;
  /** Two-letter province or territory codes. */
  provinces?: string[];
  /** Case-insensitive pattern on department code or name. */
  department?: string;
  /** Case-insensitive pattern on programme name. */
  programme?: string;
  minValue?: number;
  maxValue?: number;
  /** Recipient types to keep (default ["F"], for-profit). "P" is always skipped. */
  recipientTypes?: string[];
  /** Recipient countries to keep (default ["CA", ""]: Canada or not stated). */
  countries?: string[];
  /**
   * Case-insensitive pattern on programme names to drop (default "Canada Summer Jobs": student
   * wage subsidies whose titles are business names, never a technology lead). "" keeps everything.
   */
  excludeProgramme?: string;
}
export interface QuerySpec {
  id: string;
  query: string;
  /** Topic ids from the synonym table; when absent they are chosen from the query's words. */
  topics?: string[];
  /** Topics that must also be mentioned somewhere (title, description or programme). */
  require?: string[];
  /** Extra strong terms. */
  terms?: string[];
  filters?: Filters;
  limit?: number;
  /** Agreements shown per recipient (default 1; the rest are counted). */
  perRecipient?: number;
}

function topic(id: string) {
  const found = TOPICS[id];
  if (!found) throw new Error(`Unknown topic: ${id}`);
  return found;
}
export function planQuery(spec: QuerySpec) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(spec.id))
    throw new Error(`Query id must be lower-case letters, digits or dashes: ${spec.id}`);
  const query = fold(spec.query);
  const topics =
    spec.topics ?? Object.keys(TOPICS).filter((id) => termPattern(topic(id).triggers)?.test(query));
  const pattern = (list: "weak" | "exclude" | "programmes") =>
    termPattern(topics.flatMap((id) => topic(id)[list] ?? []));
  const strong = termPattern([...topics.flatMap((id) => topic(id).terms), ...(spec.terms ?? [])]);
  if (!strong) throw new Error(`Query "${spec.query}" selects no topic or term`);
  return {
    spec,
    topics,
    strong,
    weak: pattern("weak"),
    exclude: pattern("exclude"),
    programme: pattern("programmes"),
    require: (spec.require ?? []).map((id) =>
      termPattern([...topic(id).terms, ...(topic(id).weak ?? [])])!,
    ),
  };
}
type Plan = ReturnType<typeof planQuery>;

export interface MatchInput {
  titleEn: string;
  titleFr?: string;
  description?: string;
  programme?: string;
  /** Recipient names, removed from the titles before matching. */
  names?: string[];
}
export function foldInput(input: MatchInput) {
  const names = (input.names ?? []).map(fold).filter((name) => name.length >= 4);
  const title = (text = "") => names.reduce((rest, name) => rest.replaceAll(name, " "), fold(text));
  return {
    titleEn: title(input.titleEn),
    titleFr: title(input.titleFr),
    description: fold(input.description ?? ""),
    programme: fold(input.programme ?? ""),
  };
}

const TIER = { title: 3, programme: 3, "title-weak": 2, description: 1 };
type MatchWhere = keyof typeof TIER;
/**
 * Strong terms count in either title (then the programme name, then the description); weak terms
 * only in the English title; an exclusion anywhere vetoes; every required topic must be mentioned.
 */
export function matchText(plan: Plan, text: ReturnType<typeof foldInput>) {
  const isMentioned = (pattern: RegExp) =>
    Object.values(text).some((part) => part.search(pattern) >= 0);
  if (plan.exclude && isMentioned(plan.exclude)) return null;
  if (!plan.require.every(isMentioned)) return null;
  const places: [where: MatchWhere, pattern: RegExp | null, texts: string[]][] = [
    ["title", plan.strong, [text.titleEn, text.titleFr]],
    ["programme", plan.programme, [text.programme]],
    ["title-weak", plan.weak, [text.titleEn]],
    ["description", plan.strong, [text.description]],
  ];
  for (const [where, pattern, texts] of places) {
    const terms = pattern ? texts.flatMap((part) => part.match(pattern) ?? []) : [];
    if (terms.length) return { where, terms: unique(terms).sort() };
  }
  return null;
}

const EXTRA_COLUMNS = [
  "recipient_country",
  "recipient_province",
  "recipient_city",
  "agreement_title_fr",
  "description_en",
  "description_fr",
  "expected_results_en",
];
const COLUMNS = new Set([...sourceColumns.grants, ...EXTRA_COLUMNS]);

/** In cents, so that totals are exact. */
function toCents(value: string | null): number {
  const [whole, fraction = ""] = (value ?? "0").split(".");
  return Number(whole + fraction.slice(0, 2).padEnd(2, "0"));
}
const later = (a: string | null, b: string | null) => ((a ?? "") > (b ?? "") ? a : b);
/** "Bedford|Bedford" (bilingual cell) → "Bedford"; distinct parts are kept. */
const place = (cell = "") =>
  unique(
    cell
      .split("|")
      .map((part) => part.trim())
      .filter(Boolean),
  ).join(" / ") || null;

function matchInput(row: GrantRow, cells: Cells): MatchInput {
  return {
    titleEn: row.agreement_title_en,
    titleFr: cells.agreement_title_fr,
    description: [cells.description_en, cells.description_fr, cells.expected_results_en].join(
      " ‖ ",
    ),
    programme: row.prog_name_en,
    names: `${row.recipient_legal_name}|${row.recipient_operating_name}`.split("|"),
  };
}
function agreementFields(row: GrantRow, cells: Cells, key: string, recipientKey: string) {
  return {
    key,
    recipient: row.recipient_legal_name,
    operatingName: row.recipient_operating_name || null,
    recipientType: row.recipient_type,
    recipientKey,
    businessNumberRoot: businessNumberRoot(row.recipient_business_number),
    city: place(cells.recipient_city),
    province: (cells.recipient_province ?? "").trim() || null,
    postalArea: postalFsa(row.recipient_postal_code),
    department: row.owner_org_title,
    departmentCode: row.owner_org,
    programme: row.prog_name_en,
    title: row.agreement_title_en || (cells.agreement_title_fr ?? "").trim(),
    description: (cells.description_en || cells.description_fr || "").trim().slice(0, 600),
  };
}
interface Hit {
  match: NonNullable<ReturnType<typeof matchText>>;
  /** The business number and normalized name a recipient is looked up by. */
  recipientKeys: string[];
  country: string;
  fields: ReturnType<typeof agreementFields>;
}
interface AgreementInfo {
  /** The original row (amendment 0), else the earliest amendment. */
  amendment: number;
  value: string | null;
  locator: string;
  rows: number;
  start: string | null;
  end: string | null;
}
const newRecipient = () => ({
  latest: null as string | null,
  /** Agreements with an original row; only those are totalled, in cents. */
  agreements: new Set<string>(),
  total: 0,
  programmes: {} as Record<string, number>,
});

/** One pass over the grants CSV for every plan. */
export async function searchGrants(
  input: AsyncIterable<string | Buffer> | Iterable<string | Buffer>,
  plans: Plan[],
) {
  const stats = { rows: 0, individualsSkipped: 0, invalidRows: 0, recipients: 0 };
  const recipients = new Map<string, ReturnType<typeof newRecipient>>();
  const firstGrant = new Map<string, string>();
  const agreements = new Map<string, AgreementInfo>();
  const searches = plans.map((plan) => ({
    plan,
    types: plan.spec.filters?.recipientTypes ?? ["F"],
    hits: new Map<string, Hit>(),
  }));

  for await (const cells of readCsv(input, undefined, (header) => COLUMNS.has(header))) {
    stats.rows++;
    if (isIndividual("grants", cells)) {
      stats.individualsSkipped++;
      continue;
    }
    let row;
    try {
      row = toGrantRow(cells);
    } catch {
      stats.invalidRows++;
      continue;
    }
    const bn = businessNumberRoot(row.recipient_business_number);
    const name = nameKey(row.recipient_legal_name);
    const recipientKeys = [bn && `bn:${bn}`, name && `name:${name}`].filter((k) => !!k) as string[];
    const recipientKey = recipientKeys[0];
    if (!recipientKey) continue;
    const key = `${row.owner_org}|${row.ref_number || rowLocator("grants", row)}`;
    const start = row.agreement_start_date;

    if (start)
      for (const k of recipientKeys) firstGrant.set(k, earliest([firstGrant.get(k), start])!);
    const recipient = recipients.get(recipientKey) ?? newRecipient();
    recipients.set(recipientKey, recipient);
    recipient.latest = later(recipient.latest, start);
    if (row.amendment_number === 0 && !recipient.agreements.has(key)) {
      recipient.agreements.add(key);
      recipient.total += toCents(row.agreement_value);
      if (row.prog_name_en) increment(recipient.programmes, row.prog_name_en);
    }

    const wanted = searches.filter((search) => search.types.includes(row.recipient_type));
    if (!wanted.length) continue;
    let agreement = agreements.get(key);
    if (!agreement || row.amendment_number < agreement.amendment) {
      agreement = {
        ...(agreement ?? { rows: 0, start: null, end: null }),
        amendment: row.amendment_number,
        value: row.agreement_value,
        locator: rowLocator("grants", row),
      };
      agreements.set(key, agreement);
    }
    agreement.rows++;
    agreement.start = earliest([agreement.start, start]);
    agreement.end = later(agreement.end, row.agreement_end_date);

    const text = foldInput(matchInput(row, cells));
    for (const { plan, hits } of wanted) {
      const match = matchText(plan, text);
      const prior = hits.get(key);
      if (!match || (prior && TIER[prior.match.where] >= TIER[match.where])) continue;
      hits.set(key, {
        match,
        recipientKeys,
        country: (cells.recipient_country ?? "").trim().toUpperCase(),
        fields: agreementFields(row, cells, key, recipientKey),
      });
    }
  }
  stats.recipients = recipients.size;

  function toCandidate({ match, fields, recipientKeys }: Hit) {
    const agreement = agreements.get(fields.key)!;
    const recipient = recipients.get(fields.recipientKey)!;
    const isOriginal = agreement.amendment === 0;
    return {
      rank: 0,
      matchIn: match.where,
      matchedTerms: match.terms,
      ...fields,
      originalValue: isOriginal ? agreement.value : null,
      originalRowInFile: isOriginal,
      amendments: agreement.rows - 1,
      startDate: agreement.start,
      endDate: agreement.end,
      recipientFirstGrant: earliest(recipientKeys.map((k) => firstGrant.get(k))),
      recipientAgreements: recipient.agreements.size,
      recipientOriginalTotal: (recipient.total / 100).toFixed(2),
      recipientLatestGrant: recipient.latest,
      recipientProgrammes: Object.entries(recipient.programmes)
        .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
        .slice(0, 5)
        .map(([programme]) => programme),
      /** Agreements of the same recipient that also match but are not shown separately. */
      otherMatchingAgreements: 0,
      locator: agreement.locator,
    };
  }
  const results = searches.map(({ plan, hits }) => {
    const { spec } = plan;
    const filters = spec.filters ?? {};
    const perRecipient = spec.perRecipient ?? 1;
    const countries = filters.countries ?? ["CA", ""];
    const excludeProgramme = filters.excludeProgramme ?? "Canada Summer Jobs";
    const { minValue, maxValue, provinces } = filters;
    const department = new RegExp(filters.department ?? "", "i");
    const programme = new RegExp(filters.programme ?? "", "i");
    const excluded = excludeProgramme ? new RegExp(excludeProgramme, "i") : null;

    const matched = [...hits.values()];
    const kept = matched
      .filter(({ country }) => countries.includes(country))
      .map(toCandidate)
      .filter((c) => {
        // A missing original value (NaN) fails either limit.
        const value = Number(c.originalValue ?? NaN);
        return (
          (c.recipientFirstGrant ?? "") >= (filters.firstSince ?? "") &&
          (c.startDate ?? "") >= (filters.startSince ?? "") &&
          (!provinces?.length || (c.province !== null && provinces.includes(c.province))) &&
          (department.test(c.departmentCode) || department.test(c.department)) &&
          programme.test(c.programme) &&
          !excluded?.test(c.programme) &&
          (minValue === undefined || value >= minValue) &&
          (maxValue === undefined || value <= maxValue)
        );
      })
      .sort(
        (a, b) =>
          TIER[b.matchIn] - TIER[a.matchIn] ||
          (b.startDate ?? "").localeCompare(a.startDate ?? "") ||
          a.locator.localeCompare(b.locator),
      );
    const byRecipient = new Map<string, typeof kept>();
    for (const c of kept) append(byRecipient, c.recipientKey, c);
    const candidates = kept
      .filter((c) => byRecipient.get(c.recipientKey)!.indexOf(c) < perRecipient)
      .slice(0, spec.limit ?? 200);
    candidates.forEach((c, i) => {
      c.rank = i + 1;
      c.otherMatchingAgreements = Math.max(
        0,
        byRecipient.get(c.recipientKey)!.length - perRecipient,
      );
    });
    return {
      id: spec.id,
      query: spec.query,
      topics: plan.topics,
      require: spec.require ?? [],
      filters,
      counts: {
        matched: matched.length,
        titleMatches: matched.filter(({ match }) => TIER[match.where] === 3).length,
        afterFilters: kept.length,
        recipients: byRecipient.size,
        shown: candidates.length,
      },
      candidates,
    };
  });
  return { results, stats };
}
export type QueryResult = Awaited<ReturnType<typeof searchGrants>>["results"][number];
export type Candidate = QueryResult["candidates"][number];
