import { readFile } from "node:fs/promises";

/** Every row of a JSON Lines file. */
export const readJsonl = async <T>(path: string): Promise<T[]> =>
  (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);

export const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

export const money = (n: number) => `CA$${Math.round(n).toLocaleString("en-CA")}`;

/** Counts one more of each key. */
export function tally(counts: Record<string, number>, keys: Iterable<string>): void {
  for (const k of keys) counts[k] = (counts[k] ?? 0) + 1;
}

/** Rough token count for planning only (about 3.5 characters per token); real usage is metered. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);
