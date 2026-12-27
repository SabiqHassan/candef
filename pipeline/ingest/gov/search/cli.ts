/**
 * grant-search: a VC-style question in, specific grants out, each with a one-sentence reason once
 * judged. Leads only: output goes to research-cache/grant-search/ and nowhere else; nothing is
 * written under research/.
 *
 *   npm run grant-search -- candidates --query "first-time grants to drone companies" --id drones \
 *     --first-since 2022-01-01 --out research-cache/grant-search/<run>
 *   npm run grant-search -- candidates --queries queries.json --out research-cache/grant-search/<run>
 *   (judge <run>/<id>/to-judge.json by hand into <run>/<id>/judged.json)
 *   npm run grant-search -- report --out research-cache/grant-search/<run>
 */
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { assertCacheDir, writeReviewOutputs } from "../output";
import { markdownTable, runAsScript } from "../util";
import { JUDGED, TO_JUDGE, readJudgements, toJudgeFile, type Judgement } from "./judge";
import { planQuery, searchGrants } from "./search";
import type { Candidate, QueryResult, QuerySpec } from "./search";

/** Only research-cache/grant-search/<run> (or deeper). */
export async function assertSearchOutputDir(root: string, output: string): Promise<string> {
  const physical = await assertCacheDir(root, output, "grant-search");
  if (physical === (await assertCacheDir(root, "research-cache/grant-search")))
    throw new Error("--out must be inside research-cache/grant-search/");
  return physical;
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const heading = (query: string) => query.replace(/\|/g, "\\|").replace(/\s+/g, " ");
type Column = [header: string, valueOf: (c: Candidate) => string | null];
const joined = (...parts: (string | null)[]) => parts.filter(Boolean).join(", ");
function amount({ originalValue }: Candidate): string {
  if (originalValue === null) return "original row absent";
  return `CA$${Number(originalValue).toLocaleString("en-CA")}`;
}
const RANK_AND_RECIPIENT: Column[] = [
  ["#", (c) => String(c.rank)],
  ["Recipient (as stated)", (c) => c.recipient],
];
const TITLE_TO_START: Column[] = [
  ["Title", (c) => c.title],
  ["Original value", amount],
  ["Start", (c) => c.startDate],
];
const LOCATOR: Column = ["Row locator", (c) => `\`${c.locator}\``];
const table = (columns: Column[], candidates: Candidate[]) =>
  markdownTable(
    columns.map(([header]) => header),
    candidates.map((c) => columns.map(([, valueOf]) => valueOf(c)?.replace(/\s+/g, " "))),
    ["#", "Original value"],
  );

function candidatesMarkdown({ query, topics, filters, counts, candidates }: QueryResult): string {
  const columns: Column[] = [
    ...RANK_AND_RECIPIENT,
    ["Place", (c) => joined(c.city, c.province, c.postalArea)],
    ["Department / programme", (c) => `${c.department}: ${c.programme}`],
    ...TITLE_TO_START,
    ["Recipient's first grant", (c) => c.recipientFirstGrant],
    ["Match", (c) => `${c.matchIn}: ${c.matchedTerms.join(", ")}`],
    LOCATOR,
  ];
  return `# Grant search: ${heading(query)}

Leads only, never evidence. Topics: ${topics.join(", ")}. Filters: \`${JSON.stringify(filters)}\`.
Matched ${counts.matched} agreements (${counts.titleMatches} in the title); ${counts.afterFilters} after filters; ${counts.shown} shown.

${table(columns, candidates)}
`;
}

function judgedResults({ query, candidates }: QueryResult, judged: Map<string, Judgement>) {
  const judgedAs = (match: Judgement["match"]) =>
    candidates.filter((c) => judged.get(c.key)!.match === match);
  const yes = judgedAs("yes");
  const unsure = judgedAs("unsure");
  const precision = candidates.length ? yes.length / candidates.length : null;
  const columns: Column[] = [
    ...RANK_AND_RECIPIENT,
    ["Place", (c) => joined(c.city, c.province)],
    ...TITLE_TO_START,
    ["First grant", (c) => c.recipientFirstGrant],
    ["Why it matches", (c) => judged.get(c.key)!.reason],
    LOCATOR,
  ];
  const markdown = `# Grant search results: ${heading(query)}

Leads only, never evidence; each needs a person to read the row and the company's own sources.
Judged ${candidates.length}: ${yes.length} yes, ${unsure.length} unsure, ${judgedAs("no").length} no. Precision ${precision === null ? "n/a" : `${Math.round(precision * 100)}%`}.

## Matches

${table(columns, yes)}

## Unsure

${table(columns, unsure)}
`;
  return { markdown, precision, yes: yes.length, unsure: unsure.length };
}

const text = { type: "string" } as const;
const options = {
  out: text,
  grants: { ...text, default: "research-cache/gov-data/2026-10-13/grants.csv" },
  queries: text,
  query: { ...text, default: "" },
  id: { ...text, default: "query" },
  topics: text,
  terms: text,
  "first-since": text,
  "start-since": text,
  province: text,
  department: text,
  programme: text,
  min: text,
  max: text,
  limit: text,
} as const;
const parse = (args: string[]) => parseArgs({ args, options }).values;
type Values = ReturnType<typeof parse>;

function specFromFlags(flags: Values): QuerySpec {
  const list = (value = "") =>
    value.trim() ? value.split(",").map((item) => item.trim()) : undefined;
  const number = (value = "") => (value === "" ? undefined : Number(value));
  return {
    id: flags.id,
    query: flags.query,
    topics: list(flags.topics),
    terms: list(flags.terms),
    limit: number(flags.limit),
    filters: {
      firstSince: flags["first-since"],
      startSince: flags["start-since"],
      provinces: list(flags.province),
      department: flags.department,
      programme: flags.programme,
      minValue: number(flags.min),
      maxValue: number(flags.max),
    },
  };
}

async function writeCandidates(root: string, out: string, flags: Values): Promise<void> {
  const specs: QuerySpec[] = flags.queries
    ? JSON.parse(await readFile(resolve(root, flags.queries), "utf8"))
    : [specFromFlags(flags)];
  if (!specs.length || specs.some((spec) => !spec.query)) throw new Error("Every query needs text");
  if (new Set(specs.map((spec) => spec.id)).size !== specs.length)
    throw new Error("Duplicate query id");
  const plans = specs.map(planQuery);
  const grants = resolve(root, flags.grants);
  const { results, stats } = await searchGrants(createReadStream(grants), plans);
  for (const result of results) {
    const directory = join(out, result.id);
    await mkdir(directory, { recursive: true });
    await writeReviewOutputs(directory, {
      "candidates.json": json(result),
      "candidates.md": candidatesMarkdown(result),
      [TO_JUDGE]: json(toJudgeFile(result.query, result.candidates)),
    });
  }
  const run = {
    format: "candef-grant-search-run",
    version: 1,
    grants: relative(root, grants),
    stats,
    queries: results.map(({ id, query, topics, counts }) => ({ id, query, topics, counts })),
  };
  await writeReviewOutputs(out, { "run.json": json(run) });
  console.log(JSON.stringify({ stats, counts: results.map((r) => [r.id, r.counts]) }));
}

/** Reports on every query folder with a judged file. */
async function writeReport(out: string): Promise<void> {
  const summary = [];
  for (const id of readdirSync(out).sort()) {
    const candidatesFile = join(out, id, "candidates.json");
    const judgedFile = join(out, id, JUDGED);
    if (!existsSync(candidatesFile) || !existsSync(judgedFile)) continue;
    const result: QueryResult = JSON.parse(await readFile(candidatesFile, "utf8"));
    const { query, candidates } = result;
    const judged = await readJudgements(judgedFile, query, candidates);
    const { markdown, precision, yes, unsure } = judgedResults(result, judged);
    const results = candidates.map((c) => ({ ...c, judgement: judged.get(c.key) }));
    await writeReviewOutputs(join(out, id), {
      "results.json": json({ query, judge: "manual", precision, results }),
      "results.md": markdown,
    });
    summary.push({ id, query, judged: candidates.length, yes, unsure, precision });
  }
  await writeReviewOutputs(out, { "summary.json": json(summary) });
  console.log(JSON.stringify(summary));
}

export async function runGrantSearch(args: string[], root = process.cwd()): Promise<number> {
  const [command, ...rest] = args;
  const flags = parse(rest);
  if (!flags.out || (command !== "candidates" && command !== "report")) {
    console.log(
      "grant-search candidates (--query text [--id x --topics a,b --terms t --first-since YYYY-MM-DD --start-since --province ON,QC --department re --programme re --min n --max n --limit n] | --queries file.json) --out research-cache/grant-search/<run>\ngrant-search report --out research-cache/grant-search/<run>   (reads <run>/<id>/judged.json)\nLeads only; writes only under research-cache/grant-search/.",
    );
    return command ? 1 : 0;
  }
  const out = await assertSearchOutputDir(root, flags.out);
  await mkdir(out, { recursive: true });
  if (command === "candidates") await writeCandidates(root, out, flags);
  else await writeReport(out);
  return 0;
}
runAsScript(import.meta.url, runGrantSearch, "grant-search: ");
