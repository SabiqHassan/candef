/**
 * LOCAL PREVIEW ONLY (docs/OVERNIGHT_2026-10-15.md task 7): what the site would show if every
 * proposed record were approved, with each claim labelled by its check result ("Unverified draft …").
 *
 *   npm run preview:local        (this script, then `vite build --mode localpreview`)
 *
 * Guards, so the preview can never be deployed or shared:
 * - simulated approvals happen in memory (`approvedCorpus`); research/ is never written;
 * - the snapshot is flagged `meta.preview` and `isDemo`, and is written only under `.preview/`
 *   (gitignored; `publishSnapshot` refuses a preview anywhere else);
 * - `--audience share`, or any output folder outside `.preview/`, is refused here;
 * - the beta release checker refuses any snapshot with `meta.preview`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { arg } from "./arg";
import { compile } from "./compile/compile";
import { publishSnapshot, refuseBuild } from "./publish";
import type { CheckFile } from "./research/check/run";
import { loadResearchCorpus } from "./research/load";
import { approvedCorpus, proposedRecords } from "./research/records";

if (process.argv.includes("--audience"))
  throw new Error(
    "the local preview has no audience option: a share build of simulated approvals is refused",
  );
// A flag without its value must fail (`resolve(undefined)` throws), not fall back to the default.
const outDir = resolve(
  process.argv.includes("--out") ? arg("--out")! : join(".preview", "public", "data", "research"),
);
if (!outDir.split(/[\\/]/).includes(".preview"))
  throw new Error(`refusing to write the preview outside .preview/: ${outDir}`);

const today = new Date().toISOString().slice(0, 10);

/** The JSON files of a cache folder, oldest first by the date in their names. */
function stored<T>(folder: string, pattern: RegExp): T[] {
  const dir = join("research-cache", folder);
  if (!existsSync(dir)) return [];
  const date = (f: string) => pattern.exec(f)?.[1] ?? "";
  return readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort((a, b) => date(a).localeCompare(date(b)) || a.localeCompare(b))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as T);
}

/** The label each claim carries in the preview. */
const CHECK_DRAFT = {
  passes: "Passes every check; accepted only with the owner's batch and audit.",
  needs_you: "Needs the owner's decision.",
  fix_first: "Does not pass the check yet; it cannot be approved like this.",
};

/** What the preview reads of a file the October tier checks wrote; no tool writes them any more. */
interface TiersFile {
  batch: string;
  records: {
    id: string;
    tier: number;
    status: "pass" | "conditional" | "judgement" | "exception";
    route: string;
    rules: { rule: string; result: string }[];
  }[];
}
function tierDraft(r: TiersFile["records"][number]): string {
  const failed = r.rules.filter((x) => x.result === "fail").map((x) => x.rule);
  switch (r.status) {
    case "pass":
      return `Passes the tier ${r.tier} checks; applied only with the owner's batch and audit.`;
    case "conditional":
      return "Tier 1: matches the dataset; waits for the owner to approve the identity anchor.";
    case "judgement":
      return `Needs the owner's judgement (${r.route}).`;
    case "exception":
      return `Exception: failed ${failed.join(", ")}; not published unless the owner approves it after checking.`;
  }
}

const { corpus } = loadResearchCorpus("research");
if (!corpus) throw new Error("research/ does not validate");
const tiers = stored<TiersFile>("tiers", /^tiers-(.*)\.json$/).at(-1);
const draftLabels = Object.fromEntries([
  ...(tiers?.records ?? []).map((r) => [r.id, tierDraft(r)]),
  // Each check covers some companies; the newest result of a record counts.
  ...stored<CheckFile>("check", /(\d{4}-\d\d-\d\d)\.json$/).flatMap((f) =>
    f.records.map((r) => [r.id, CHECK_DRAFT[r.result]]),
  ),
]) as Record<string, string>;
for (const { record } of proposedRecords(corpus))
  draftLabels[record.id] ??= tiers
    ? "Not yet evaluated by the tier checks (added after the last tiers run)."
    : "Not checked yet.";
for (const id of Object.keys(draftLabels)) draftLabels[id] = `Unverified draft. ${draftLabels[id]}`;

// `--companies <cards.json>`: simulate approval only for these companies (plus contextual
// organizations such as departments, investors and foreign parents). Universe companies outside
// the list keep their records proposed, so they drop out of the preview.
let only: Set<string> | undefined;
if (process.argv.includes("--companies")) {
  const cardsFile = arg("--companies")!;
  const cards: { orgSlugs: string[] }[] = JSON.parse(readFileSync(resolve(cardsFile), "utf8"));
  const idOf = new Map(corpus.organizations.map((o) => [o.slug, o.id]));
  const chosen = new Set(
    cards
      .flatMap((k) => k.orgSlugs)
      .map((slug) => {
        const id = idOf.get(slug);
        if (!id) throw new Error(`--companies: unknown organization ${slug}`);
        return id;
      }),
  );
  const included = corpus.assertions.filter(
    (a) =>
      a.predicate === "eligibility" && (a.value as { decision?: string }).decision === "included",
  );
  const left = new Set(included.map((a) => a.subjectId).filter((id) => !chosen.has(id)));
  only = new Set(
    [
      ...corpus.assertions.filter((a) => !left.has(a.subjectId)),
      ...corpus.rounds.filter((r) => chosen.has(r.companyId)),
      ...corpus.agreements.filter((g) => g.parties.some((p) => chosen.has(p.orgId))),
      ...corpus.acquisitions.filter((q) => chosen.has(q.acquirerId) || chosen.has(q.targetId)),
    ].map((r) => r.id),
  );
  console.log(`preview limited to ${chosen.size} organizations from ${cardsFile}`);
}

const result = compile(approvedCorpus(corpus, today, only), { today, draftLabels });
if (!result.snapshot) refuseBuild(result.failures, 6);
if (!result.snapshot.meta.preview)
  throw new Error("internal: the preview snapshot must be flagged");
const published = publishSnapshot(outDir, result.snapshot);
console.log(
  `preview snapshot → ${outDir}/${published.file} (${result.snapshot.coverage.inUniverse} companies${tiers ? `; tiers ${tiers.batch.slice(0, 12)}` : ""})`,
);
