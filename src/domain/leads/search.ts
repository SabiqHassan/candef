/**
 * Filters and ranking for the lead search, shared by the command line (pipeline) and the site.
 * Pure: no file, network, React or model. The same query over the same documents gives the same
 * order. How a row maps to topic tags is injected (`lineTags`): the pipeline derives them from
 * keyword lists, the site reads precomputed tags.
 */
import { PROVINCES } from "../provinces";
import type { SearchQuery } from "./query";
import { expandQuery, scoreAll } from "./rank";
import type { SiteLead, SiteLine } from "./siteData";

/** One government row: a grant or a contract. */
export type LeadLine = Omit<SiteLine, "tags">;

/** What the filters and the ranking read of one company. */
export interface SearchableLead extends Omit<SiteLead, "tier" | "tierEvidence" | "lines"> {
  tier: string;
  tierEvidence: { rule: string }[];
  lines: LeadLine[];
}

const PROVINCE_CODES = new Map<string, string>([
  ...PROVINCES.map(([code, name]) => [name.toLowerCase(), code] as const),
  ["québec", "QC"],
  ["newfoundland", "NL"],
  ["pei", "PE"],
]);
const PROVINCE_GROUPS: Record<string, string[]> = {
  atlantic: ["NB", "NS", "PE", "NL"],
  prairies: ["AB", "SK", "MB"],
  territories: ["YT", "NT", "NU"],
};

export const normProvince = (p: string) => PROVINCE_CODES.get(p.toLowerCase()) ?? p.toUpperCase();
const expandProvince = (p: string) =>
  PROVINCE_GROUPS[p.trim().toLowerCase()] ?? [normProvince(p.trim())];

/** Abbreviations people type, mapped to the words in the stored programme names. */
const PROGRAMME_ALIASES: Record<string, string> = {
  ideas: "innovation for defence excellence and security",
  diana: "defence innovation accelerator",
  irap: "industrial research assistance",
  rdii: "regional defence investment",
  sadi: "strategic aerospace and defence",
};

const contains = (text: string, part: string) => text.toLowerCase().includes(part.toLowerCase());
/** A date on or after `since`; a bare year means its first day, and an unknown date never passes. */
const onOrAfter = (date: string | null, since: string) =>
  (date ?? "") >= (since.length === 4 ? `${since}-01-01` : since);

function filterFor<D extends SearchableLead>(
  q: SearchQuery,
  lineTags: (l: D["lines"][number]) => readonly string[],
): (d: D) => boolean {
  // A model that writes the query may send null for a filter it does not use, or a word
  // where the tool asks for a list of provinces (which then matches nothing).
  const tags = q.tags ?? [];
  const departments = q.departments ?? [];
  const programmes = q.programmes ?? [];
  const categories = q.categories ?? [];
  const provinces = new Set([...(q.provinces ?? [])].flatMap(expandProvince));
  const tagged = (has: readonly string[]) => tags.some((t) => has.includes(t));
  // One contract row must satisfy the category and, when given, the department.
  const inCategory = (l: LeadLine) =>
    !categories.length ||
    (l.kind === "contract" && categories.some((c) => contains(l.description, c)));
  const inDepartment = (l: LeadLine) =>
    !departments.length ||
    departments.some(
      (x) => contains(l.department, x) || l.ownerOrg.toLowerCase() === x.toLowerCase(),
    );
  // With tags too, the same grant row must carry the tag (cyber work funded by that programme).
  const underProgramme = (l: D["lines"][number]) =>
    l.kind === "grant" &&
    (!q.programmeSince || onOrAfter(l.date, q.programmeSince)) &&
    programmes.some((p) => {
      const alias = PROGRAMME_ALIASES[p.trim().toLowerCase()];
      return contains(l.programme, p.trim()) || (!!alias && contains(l.programme, alias));
    }) &&
    (!tags.length || tagged(lineTags(l)));
  return (d) =>
    (q.tiers as string[]).includes(d.tier) &&
    (!tags.length || tagged(d.tags)) &&
    (!provinces.size || d.provinces.some((p) => provinces.has(normProvince(p)))) &&
    (!q.firstSeenAfter || onOrAfter(d.firstDate, q.firstSeenAfter)) &&
    (!q.firstGrantAfter || onOrAfter(d.firstGrantDate, q.firstGrantAfter)) &&
    (q.firstTimeGrantRecipient ?? d.firstTimeGrantRecipient) === d.firstTimeGrantRecipient &&
    d.grantValue + d.contractValue <= (q.maxTotalValue ?? Infinity) &&
    ((!categories.length && !departments.length) ||
      d.lines.some((l) => inCategory(l) && inDepartment(l))) &&
    (!programmes.length || d.lines.some(underProgramme));
}

const TIER_FACTOR: Record<string, number> = { A: 1, D: 0.6, B: 0.45, C: 0.35 };

/** How strong the link is: tier, then structured or category rules above defence text alone. */
function strength(d: SearchableLead): number {
  const fired = (rule: RegExp) => d.tierEvidence.some((e) => rule.test(e.rule));
  let rules = 1;
  if (d.tier === "A" && !fired(/^[125]/)) rules = fired(/^3/) ? 0.9 : 0.8;
  return TIER_FACTOR[d.tier]! * rules * (d.judgeSaidNo ? 0.9 : 1);
}

/** With no text to match: more kinds of rule evidence and more money rank higher among equals. */
function standing(d: SearchableLead): number {
  const kinds = new Set(d.tierEvidence.map((e) => e.rule[0])).size;
  // Corrections can bring a total below zero, which has no logarithm: it counts as no money.
  const money = Math.max(0, d.grantValue + d.contractValue);
  return 1 + 0.05 * Math.min(kinds, 4) + 0.01 * Math.log10(1 + money);
}

/** Every company that passes the filters (and, with text, matches it), best first. */
export function rankLeads<D extends SearchableLead>(
  docs: readonly D[],
  q: SearchQuery,
  lineTags: (l: D["lines"][number]) => readonly string[],
): { d: D; score: number }[] {
  const candidates = docs.filter(filterFor<D>(q, lineTags));
  const query = expandQuery(q.text ?? "");
  const relevance = query.size ? scoreAll(query, candidates) : candidates.map(standing);
  return candidates
    .map((d, i) => ({ d, score: strength(d) * relevance[i]! }))
    .filter((r) => !query.size || r.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.d.lastDate ?? "").localeCompare(a.d.lastDate ?? "") ||
        (a.d.key < b.d.key ? -1 : 1),
    );
}
