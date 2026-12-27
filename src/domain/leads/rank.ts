/**
 * Keyword ranking for the leads search: a small BM25 over weighted fields, with synonym expansion
 * from the tag vocabulary. No model, no network; the same query over the same documents gives the
 * same scores.
 */
import type { SiteLead, SiteLine } from "./siteData";
import { SYNONYM_GROUPS } from "./vocabulary";

/** The parts of a company the text search reads. */
export interface Searchable extends Pick<SiteLead, "name" | "otherNames" | "reason"> {
  lines: Pick<SiteLine, "title" | "description" | "programme">[];
}

const STOP = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "is",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with",
  "who",
  "which",
  "companies",
  "company",
  "firms",
  "firm",
  "canada",
  "canadian",
  "inc",
  "ltd",
  "corp",
  "limited",
  "new",
]);

export const foldAccents = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Light plural stripping: "batteries" is "battery", "drones" is "drone". */
const stem = (w: string) =>
  w.length > 4 && w.endsWith("s") ? w.replace(/ies$/, "y").replace(/([^su])s$/, "$1") : w;

/** Lowercase word stems, accents removed, stop words dropped. */
const tokenize = (text: string) =>
  (
    foldAccents(text)
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g) ?? []
  )
    .filter((w) => !STOP.has(w))
    .map(stem);

const SYNONYMS = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  const stems = group.flatMap(tokenize);
  for (const s of stems) SYNONYMS.set(s, [...(SYNONYMS.get(s) ?? []), ...stems]);
}

/** The weight of each word to look for: a typed word counts 1, its synonyms 0.6. */
export function expandQuery(text: string): Map<string, number> {
  const query = new Map<string, number>();
  for (const word of tokenize(text)) {
    query.set(word, 1);
    for (const s of SYNONYMS.get(word) ?? []) if (!query.has(s)) query.set(s, 0.6);
  }
  return query;
}

const lineTexts = (l: Searchable["lines"][number]) =>
  [l.title, l.description.slice(0, 400), l.programme] as const;

interface TermIndex {
  /** Weighted term frequency: name x3, project title x2, everything else x1. */
  tf: Map<string, number>;
  length: number;
}
const indexed = new WeakMap<Searchable, TermIndex>();
/** The words of reasons and rows: the same categories and titles come back thousands of times. */
const wordsOf = new Map<string, string[]>();
function readOnce(text: string): string[] {
  let words = wordsOf.get(text);
  if (!words) wordsOf.set(text, (words = tokenize(text)));
  return words;
}

/** One company's term index, kept so that a second search does not read its text again. */
export function termsOf(doc: Searchable): TermIndex {
  let index = indexed.get(doc);
  if (index) return index;
  index = { tf: new Map(), length: 0 };
  indexed.set(doc, index);
  const { tf } = index;
  const add = (words: string[], weight: number) => {
    for (const t of words) tf.set(t, (tf.get(t) ?? 0) + weight);
  };
  add(tokenize([doc.name, ...doc.otherNames].join(" ")), 3);
  add(readOnce(doc.reason), 1);
  for (const l of doc.lines) {
    const [title, description, programme] = lineTexts(l);
    add(readOnce(title), 2);
    add(readOnce(description), 1);
    add(readOnce(programme), 1);
  }
  for (const n of tf.values()) index.length += n;
  return index;
}

const K1 = 1.2;
const B = 0.75;

/** The BM25 score of every document, with word rarity measured over these documents. */
export function scoreAll(query: Map<string, number>, docs: readonly Searchable[]): number[] {
  const indexes = docs.map(termsOf);
  const average = indexes.reduce((sum, d) => sum + d.length, 0) / docs.length || 1;
  const words = [...query].map(([term, weight]) => {
    const df = indexes.filter((d) => d.tf.has(term)).length;
    return { term, weight: weight * Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)) };
  });
  return indexes.map((d) => {
    let score = 0;
    for (const { term, weight } of words) {
      const f = d.tf.get(term);
      if (f) score += weight * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.length) / average)));
    }
    return score;
  });
}

/** Where the words of a query appear in one company: its name, the triage reason, or a row. */
export function matchedFields(text: string, doc: Searchable) {
  const query = expandQuery(text);
  const found = (...texts: string[]) =>
    [...new Set(texts.flatMap(tokenize))].filter((t) => query.has(t));
  return [
    { field: "name" as const, terms: found(doc.name, ...doc.otherNames) },
    { field: "reason" as const, terms: found(doc.reason) },
    ...doc.lines.map((l, line) => ({
      field: "line" as const,
      line,
      terms: found(...lineTexts(l)),
    })),
  ].filter((m) => m.terms.length);
}
