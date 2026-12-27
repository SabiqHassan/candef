/**
 * Reads the answers of the outside fact-check (scripts/research/muse-check.ts writes the questions).
 * Strict towards a confirmation: a CONFIRMED counts when the checker says it opened the listed source,
 * that the source supports the claim, and lists a page it opened. Not towards a disagreement: that
 * counts however it is written, and whatever cannot be read is reported to the owner.
 * An answer is matched by its claim code (claims.ts), never by its position. Answers are leads: they
 * are not evidence and never enter a record.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { append } from "../../../src/domain/collections";

const Result = z.object({
  id: z.string(),
  verdict: z.enum([
    "CONFIRMED",
    "WRONG",
    "PARTLY_WRONG",
    "OUTDATED",
    "NOT_IN_SOURCE",
    "WEAK_JUDGEMENT",
    "UNREACHABLE",
  ]),
  source_says: z.string().nullish(),
  listed_source_opened: z.boolean(),
  listed_source_supports: z.boolean().nullish(),
  urls_opened: z.array(z.string()),
});
const Missing = z.object({
  company: z.string(),
  what: z.string().min(1),
  date: z.string().nullish(),
  url: z.string().nullish(),
});

export interface Answer {
  /** Who answered, from the file name. */
  tool: string;
  /**
   * confirmed: counts for the record. objection: the checker disagrees, or the listed source does
   * not say it. none: it could not check, or does not say it opened the source.
   */
  counts: "confirmed" | "objection" | "none";
  verdict: string;
  /** What the checker read, shortened: shown to a person, never stored in research/. */
  says: string;
}
export type Answers = Map<string, Answer[]>;

function judge(r: z.infer<typeof Result>): Answer["counts"] {
  if (r.verdict === "UNREACHABLE") return "none";
  if (r.verdict !== "CONFIRMED" || r.listed_source_supports === false) return "objection";
  const opened = r.listed_source_opened && r.urls_opened.some((u) => /^https?:\/\/\S+$/.test(u));
  return opened && r.listed_source_supports ? "confirmed" : "none";
}

/**
 * The JSON code blocks of an answer, also one that was never closed, and the text around them. A
 * bare JSON file is one block.
 */
function blocks(text: string) {
  const found: string[][] = [];
  const around: string[] = [];
  let open = false;
  for (const line of text.split(/\r?\n/)) {
    const fence = /^\s*```(\w*)\s*$/.exec(line);
    if (!fence) (open ? found.at(-1)! : around).push(line);
    else if (open && !fence[1]) open = false;
    else {
      found.push([]);
      open = true;
    }
  }
  return found.length
    ? { blocks: found.map((lines) => lines.join("\n")), around: around.join("\n") }
    : { blocks: [text], around: "" };
}

/** One whole object without objects inside; braces in a string do not count. */
const FLAT_OBJECT = /\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*\}/g;

const wholeObjects = (text: string) =>
  (text.match(FLAT_OBJECT) ?? []).flatMap((object) => {
    try {
      return [JSON.parse(object) as unknown];
    } catch {
      return [];
    }
  });

/** The objects of a block. A long answer stops after a complete object, which leaves a list open. */
function objectsIn(block: string): { objects: unknown[]; cut: boolean } {
  try {
    const json: unknown = JSON.parse(block);
    return { objects: Array.isArray(json) ? json : [json], cut: false };
  } catch {
    return { objects: wholeObjects(block), cut: true };
  }
}

const CLAIM_ID = /P\d+-\d+-[0-9a-f]{8}\b/gi;
const shorten = (text: unknown) =>
  typeof text === "string" ? text.replace(/\s+/g, " ").slice(0, 200) : "";

/** A disagreement in an answer that is not in the asked form ("Wrong", no list of pages); or null. */
function looseObjection(item: Partial<Record<string, unknown>>, tool: string): Answer | null {
  const said = typeof item.verdict === "string" ? item.verdict.trim() : "";
  const verdict = said.toUpperCase().replace(/[^A-Z]+/g, "_");
  const agrees = !verdict || /^(CONFIRMED|UNREACHABLE)/.test(verdict);
  if (agrees && item.listed_source_supports !== false) return null;
  return { tool, counts: "objection", verdict: verdict || "NO", says: shorten(item.source_says) };
}

/** One saved answer. `problems` lists everything that could not be counted. */
export function readAnswer(text: string, tool: string) {
  const answers: { code: string; answer: Answer }[] = [];
  const missing: z.infer<typeof Missing>[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();

  function read(item: unknown) {
    const lead = Missing.safeParse(item);
    if (lead.success) return missing.push(lead.data);
    const fields = (item ?? {}) as Partial<Record<string, unknown>>;
    const id = typeof fields.id === "string" ? fields.id.trim() : "an answer";
    seen.add(id.toLowerCase());
    const code = /^P\d+-\d+-([0-9a-f]{8})$/i.exec(id)?.[1]!.toLowerCase();
    const { success, data } = Result.safeParse(item);
    if (success && !code) return problems.push(`${id} does not carry the code of a claim`);
    const answer: Answer | null = success
      ? { tool, counts: judge(data), verdict: data.verdict, says: shorten(data.source_says) }
      : looseObjection(fields, tool);
    if (answer && code) answers.push({ code, answer });
    else problems.push(`${id} is not in the asked form`);
  }

  const { blocks: found, around } = blocks(text);
  for (const [i, block] of found.entries()) {
    const { objects, cut } = objectsIn(block);
    if (cut)
      problems.push(`block ${i + 1} is cut off; only its ${objects.length} whole answers count`);
    objects.forEach(read);
  }
  wholeObjects(around).forEach(read);
  for (const id of new Set(text.match(CLAIM_ID)))
    if (!seen.has(id.toLowerCase())) problems.push(`${id} is named, but no answer to it was read`);
  return { answers, missing, problems };
}

/** Claude prepared the records, so an answer by Claude is never an outside check. */
const CLAUDE = /claude|opus|sonnet|haiku|fable/i;

/**
 * Every answer saved under research-cache/muse-check/, in a folder called `returns`: `P01.md` is
 * Muse's, `P01__gemini.md` another tool's. All answers to a claim are kept, so asking again until
 * somebody agrees never hides a disagreement.
 */
export function loadAnswers(cacheDir: string) {
  const dir = join(cacheDir, "muse-check");
  const byCode: Answers = new Map();
  const missing: (z.infer<typeof Missing> & { file: string })[] = [];
  const problems: string[] = [];
  const files = existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]) : [];
  for (const file of files.map((f) => f.replaceAll("\\", "/")).sort()) {
    // The folder before `returns` is named after companies, so it says nothing about who answered.
    const saved = /(?:^|\/)returns\/(.+)$/.exec(file)?.[1];
    if (!saved || !statSync(join(dir, file)).isFile()) continue;
    if (!/\.(md|txt|json)$/i.test(saved)) {
      problems.push(`${file} cannot be read: save the answer as a text file (.md)`);
      continue;
    }
    const tool = /__([^_].*)\.\w+$/.exec(basename(file))?.[1] ?? "Muse";
    if (CLAUDE.test(saved)) {
      problems.push(`${file}: an answer by Claude does not count`);
      continue;
    }
    const read = readAnswer(readFileSync(join(dir, file), "utf8"), tool);
    for (const { code, answer } of read.answers) append(byCode, code, answer);
    missing.push(...read.missing.map((m) => ({ ...m, file })));
    // The general look at the site asks without codes: only a coded answer saved there is a problem.
    const general = file.startsWith("returns/");
    const reported = read.problems.filter((p) => !general || p.search(CLAIM_ID) >= 0);
    problems.push(...reported.map((p) => `${file}: ${p}`));
  }
  return { byCode, missing, problems };
}
