/**
 * Judge stage of the grant search: a person (or Claude in a session) decides by hand whether each
 * candidate really matches the query and says why in one sentence. A judgement is a lead, never
 * evidence: it creates no research record.
 */
import { readFile } from "node:fs/promises";
import type { Candidate } from "./search";

export interface Judgement {
  match: "yes" | "no" | "unsure";
  reason: string;
}
export const TO_JUDGE = "to-judge.json";
export const JUDGED = "judged.json";

/** One sentence: non-empty, single line, at most 300 characters. */
export function checkJudgement(value: unknown): Judgement {
  const { match, reason: stated } = (value ?? {}) as Partial<Judgement>;
  if (match !== "yes" && match !== "no" && match !== "unsure")
    throw new Error("match must be yes, no or unsure");
  const reason = typeof stated === "string" ? stated.trim() : "";
  if (!reason || reason.length > 300 || /[\r\n]/.test(reason))
    throw new Error("reason must be one sentence on one line (at most 300 characters)");
  return { match, reason };
}

export const toJudgeFile = (query: string, candidates: Candidate[]) => ({
  format: "candef-grant-search-to-judge",
  version: 1,
  query,
  instructions:
    'For each item write {key, match: "yes" | "no" | "unsure", reason: one sentence} into judged.json (format candef-grant-search-judged). Judge only from the text shown; a match is a lead, not evidence.',
  items: candidates.map((c) => ({
    key: c.key,
    rank: c.rank,
    recipient: c.recipient,
    title: c.title,
    description: c.description,
    programme: c.programme,
    department: c.department,
    matchedTerms: c.matchedTerms,
  })),
});

/** The hand-judged file; every candidate must be judged, exactly once, and nothing else. */
export async function readJudgements(
  path: string,
  query: string,
  candidates: Candidate[],
): Promise<Map<string, Judgement>> {
  const file = JSON.parse(await readFile(path, "utf8"));
  if (file.format !== "candef-grant-search-judged" || file.version !== 1)
    throw new Error("Not a judged file");
  if (file.query !== query) throw new Error("Judged file is for a different query");
  const judged = new Map<string, Judgement>();
  for (const item of file.judgements) {
    if (judged.has(item.key)) throw new Error(`Duplicate judgement: ${item.key}`);
    judged.set(item.key, checkJudgement(item));
  }
  const keys = candidates.map((c) => c.key);
  const refuse = (problem: string, wrong: string[]) => {
    if (wrong.length) throw new Error(`${problem}: ${wrong.slice(0, 5).join(", ")}`);
  };
  refuse(
    "Not judged",
    keys.filter((key) => !judged.has(key)),
  );
  refuse(
    "Judged keys not in this run",
    [...judged.keys()].filter((key) => !keys.includes(key)),
  );
  return judged;
}
