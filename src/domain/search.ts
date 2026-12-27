/**
 * Company and institution search (backlog "Search v2", 2026-10-14).
 *
 * What a person types is matched against everything that identifies an organization, not just the
 * display name: legal name, earlier legal names, city and province, sector and subsector labels,
 * stock ticker and registry numbers. Word order does not matter ("ottawa space" finds a space
 * company in Ottawa), punctuation and accents are ignored ("Nuvu" finds "Nüvü"), and results are
 * ranked so that the company whose name was typed comes before one that merely mentions it.
 * Pure functions over `OrgView`; nothing here invents data.
 */
import { provinceName } from "./provinces";
import type { OrgView } from "./schema/snapshot";

/**
 * Lower-case, accent-free text with every run of punctuation collapsed to one space.
 */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const MAX_TOKENS = 8;

export interface Query {
  /** The folded query as one phrase. */
  phrase: string;
  tokens: string[];
}

export function parseQuery(q: string): Query {
  const phrase = fold(q);
  return { phrase, tokens: phrase ? phrase.split(" ").slice(0, MAX_TOKENS) : [] };
}

/** The searchable text of an organization; `legal` is its legal names, to compare each whole. */
function buildEntry(o: OrgView) {
  const { alternatives = [], history = [], value } = o.legalName;
  const legal = [{ value }, ...alternatives, ...history].flatMap((v) =>
    v.value ? fold(v.value) : [],
  );
  const hq = o.hq.value;
  const where = [hq?.city, hq?.region, hq?.province, hq?.province && provinceName(hq.province)];
  const segments = [o.segment.value?.label, o.segment.value?.sectorLabel];
  const { ticker, exchange } = o.listing.value ?? {};
  const name = fold(o.name);
  // "St. John's" is also typed "st johns": both spellings are findable.
  const place = where.join(" ");
  const about = fold(
    [
      place,
      place.replace(/['’]/g, ""),
      ...segments,
      ...o.secondarySegments.map((s) => s.label),
      ticker,
      exchange,
      ...(o.identifiers ?? []).map((i) => i.value),
    ].join(" "),
  );
  return { name, legal, about, all: [name, ...legal, about].join(" ") };
}

const cache = new WeakMap<OrgView, ReturnType<typeof buildEntry>>();

function entryOf(o: OrgView) {
  const entry = cache.get(o) ?? buildEntry(o);
  cache.set(o, entry);
  return entry;
}

const startsWord = (text: string, token: string) =>
  text.startsWith(token) || text.includes(` ${token}`);

/**
 * 0 when the organization does not match; otherwise a rank (higher is better). Every word typed
 * must appear somewhere in the organization's searchable text.
 */
export function scoreOrg(o: OrgView, { phrase, tokens }: Query): number {
  if (!tokens.length) return 1;
  const { name, legal, about, all } = entryOf(o);
  if (!tokens.every((t) => all.includes(t))) return 0;
  if (name === phrase) return 1000;
  if (name.startsWith(phrase)) return 800;
  if (name.includes(` ${phrase}`)) return 700;
  if (legal.some((l) => l.startsWith(phrase))) return 600;
  if (name.includes(phrase)) return 500;
  const scoreWord = (word: string) => {
    if (startsWord(name, word)) return 100;
    if (name.includes(word)) return 70;
    if (legal.some((l) => startsWord(l, word))) return 50;
    return startsWord(about, word) ? 20 : 10;
  };
  return tokens.reduce((sum, word) => sum + scoreWord(word), 0);
}
