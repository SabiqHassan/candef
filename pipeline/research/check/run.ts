/**
 * Runs the check over a scope with everything it needs from research-cache/. Read-only on research/;
 * agents may run it. `confirmBatch` runs it again for `candef apply-decisions` (owner only).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Corpus } from "../../../src/domain/schema/corpus";
import { sha256 } from "../../compile/hash";
import type { MigrationPlan } from "../../ingest/gov/migration";
import { AuthoringError } from "../authoring";
import { visibleText } from "../capture";
import { reviewUnits } from "../decisions";
import { loadReads } from "../verificationRead";
import { loadAnswers } from "./answers";
import { auditSample, batchHash, CHECK_VERSION, checkRecords } from "./check";
import { citedRefs, CORPORATIONS_SOURCE, DATASET_SOURCES, loadFederalRows } from "./government";
import { normalize } from "./match";
import { recordsById, type ReadCapture } from "./values";

// ---- Scope ----------------------------------------------------------------------------------

export interface Scope {
  /** Names the output files. */
  name: string;
  /** Organization slugs. */
  companies: string[];
  /** Only these records of the companies (the rounds radar's new rounds); null = all of them. */
  records: string[] | null;
}

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;

/** `--cohort batch11`, `--cohort radar` or `--companies slug,slug`. */
export function scopeFrom(cohort: string | undefined, companies: string | undefined): Scope {
  if (companies) {
    const slugs = companies.split(",").map((s) => s.trim());
    // The code keeps two lists that start alike from overwriting each other's files.
    const code = sha256(slugs.join()).slice(0, 6);
    const [first = ""] = slugs;
    const name = slugs.length === 1 ? first : `${first}-and-${slugs.length - 1}-more-${code}`;
    return { name, companies: slugs, records: null };
  }
  if (!cohort || !/^(batch\d+|radar)$/.test(cohort))
    throw new AuthoringError(
      "say what to check: --cohort batch11, --cohort radar or --companies slug,slug",
    );
  // The first ten companies have their own folder name.
  const dir = resolve("docs/verification", cohort === "batch1" ? "blind-v2-internal" : cohort);
  if (!existsSync(join(dir, "cards.json")))
    throw new AuthoringError(`unknown cohort ${cohort}: no ${join(dir, "cards.json")}`);
  const cards = readJson<{ orgSlugs: string[] }[]>(join(dir, "cards.json"));
  const list = join(dir, "records.json");
  return {
    name: cohort,
    companies: cards.flatMap((c) => c.orgSlugs),
    records: existsSync(list) ? readJson<{ recordIds: string[] }>(list).recordIds : null,
  };
}

/** The records of the organizations in `orgSlugs` (all records when there is no scope). */
export function scopeRecords<T extends { orgId: string }>(
  records: T[],
  corpus: Corpus,
  orgSlugs: readonly string[] | undefined,
): T[] {
  if (!orgSlugs) return records;
  const ids = new Set(
    orgSlugs.map((slug) => {
      const org = corpus.organizations.find((o) => o.slug === slug);
      if (!org) throw new AuthoringError(`unknown organization ${slug}`);
      return org.id;
    }),
  );
  return records.filter((r) => ids.has(r.orgId));
}

/** Keeps only the listed records; no list keeps everything. */
export function limitToRecords<T extends { id: string }>(
  records: T[],
  recordIds: readonly string[] | null | undefined,
): T[] {
  if (!recordIds) return records;
  const keep = new Set(recordIds);
  return records.filter((r) => keep.has(r.id));
}

// ---- Inputs from research-cache/ ------------------------------------------------------------

/**
 * Reads a capture's text for matching. The text hash must equal the registered `textSha256`, so an
 * edited or replaced file is never read as the capture. PDFs and other binaries use a `.txt` sidecar
 * (their extracted text) whose hash is the registered text hash.
 */
export function captureReader(corpus: Corpus, cacheDir: string): ReadCapture {
  const sources = new Map(corpus.sources.map((s) => [s.id, s]));
  const memo = new Map<string, string | null>();
  const read = (sourceId: string, captureId: string): string | null => {
    const capture = sources.get(sourceId)?.captures?.find((c) => c.id === captureId);
    if (!capture?.textSha256 || /\.csv$/i.test(capture.path)) return null;
    const path = join(cacheDir, capture.path);
    const html = /\.html?$/i.test(path);
    const textPath = html || /\.(txt|json|md)$/i.test(path) ? path : `${path}.txt`;
    if (!existsSync(textPath)) return null;
    const raw = readFileSync(textPath, "utf8");
    const text = html ? visibleText(raw) : raw;
    return sha256(text) === capture.textSha256 ? normalize(text) : null;
  };
  return (sourceId, captureId) => {
    const key = `${sourceId}@${captureId}`;
    if (!memo.has(key)) memo.set(key, read(sourceId, captureId));
    return memo.get(key)!;
  };
}

/** The latest copy of a federal dataset, when that file is in the cache. */
function datasetFile(corpus: Corpus, sourceId: string, cacheDir: string): string | null {
  const captures = corpus.sources.find((s) => s.id === sourceId)?.captures ?? [];
  const latest = captures.filter((c) => /\.csv$/i.test(c.path)).at(-1);
  const path = latest && join(cacheDir, latest.path);
  return path && existsSync(path) ? path : null;
}

function latestPlan(cacheDir: string): MigrationPlan | null {
  const file = join(cacheDir, "gov-linkage", "plan-post", "migration.json");
  // reconcile-cli writes { hash, plan, … }.
  return existsSync(file) ? readJson<{ plan: MigrationPlan }>(file).plan : null;
}

// ---- The run --------------------------------------------------------------------------------

interface CheckOptions {
  cacheDir: string;
  today: string;
  scope: Scope;
}

/** A check as stored: what the page shows and `apply-decisions` binds to. */
export type CheckFile = Awaited<ReturnType<typeof runCheck>>;

/** Checks every proposed record in scope. Nothing is written. */
export async function runCheck(corpus: Corpus, { cacheDir, today, scope }: CheckOptions) {
  const units = limitToRecords(
    scopeRecords(reviewUnits(corpus, today), corpus, scope.companies),
    scope.records,
  );
  const byId = recordsById(corpus);
  const outside = loadAnswers(cacheDir);
  const records = checkRecords(units, {
    corpus,
    today,
    readCapture: captureReader(corpus, cacheDir),
    reads: loadReads(cacheDir),
    govRows: await loadFederalRows(
      {
        contracts: datasetFile(corpus, DATASET_SOURCES.contracts, cacheDir),
        grants: datasetFile(corpus, DATASET_SOURCES.grants, cacheDir),
        corporations: datasetFile(corpus, CORPORATIONS_SOURCE, cacheDir),
      },
      citedRefs(units.map((u) => byId.get(u.id)!)),
    ),
    plan: latestPlan(cacheDir),
    answers: outside.byCode,
  });
  const batch = batchHash(records);
  const count = (result: string) => records.filter((r) => r.result === result).length;
  return {
    format: "candef-check",
    version: 1,
    rules: CHECK_VERSION,
    today,
    generatedAt: new Date().toISOString(),
    /** Binds the batch: rules, records, results and evidence hashes. */
    batch,
    scope,
    counts: {
      passes: count("passes"),
      needs_you: count("needs_you"),
      fix_first: count("fix_first"),
    },
    /** Record IDs the owner checks by hand, in the order drawn. */
    audit: auditSample(records, corpus, batch),
    records,
    /** Events the outside checkers say are missing: leads to follow up, never facts. */
    missing: outside.missing,
    /** Outside answers that were not counted, and why. */
    answerProblems: outside.problems,
  };
}

/** The stored check a decisions file was made from. */
export function storedCheck(cacheDir: string, batch: string): CheckFile {
  const dir = join(cacheDir, "check");
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  const checks = files.flatMap((f) => {
    try {
      return readJson<CheckFile>(join(dir, f));
    } catch {
      return []; // half written or damaged: not the check that made the page
    }
  });
  const found = checks.find((c) => c.batch === batch);
  if (found?.format !== "candef-check")
    throw new AuthoringError(
      "the check this page was made from is not in research-cache/check any more. Run candef check again and import your decisions into the new page.",
    );
  return found;
}

/**
 * Runs the stored check again. Everything the owner decided on has to be as the page showed it:
 * records, saved copies, dataset rows, outside answers and rules.
 */
export async function confirmBatch(corpus: Corpus, stored: CheckFile, cacheDir: string) {
  const fresh = await runCheck(corpus, { cacheDir, today: stored.today, scope: stored.scope });
  if (fresh.batch === stored.batch) return fresh;
  const now = new Map(fresh.records.map((r) => [r.id, r]));
  const changed = stored.records.filter((r) => {
    const f = now.get(r.id);
    return f?.hash !== r.hash || f.result !== r.result || f.reason !== r.reason;
  });
  const which = changed.length
    ? ` (${changed.length} record(s): ${changed
        .slice(0, 5)
        .map((r) => r.id)
        .join(", ")})`
    : "";
  throw new AuthoringError(
    `something changed since the page was made${which}. Run candef check again and import your decisions into the new page: only those for changed records are lost.`,
  );
}
