/**
 * Rounds radar (P-68, docs/RADAR.md). Leads only: the sweep never writes to research/.
 *
 *   npx tsx scripts/research/radar.ts sweep [--since YYYY-MM-DD] [--until YYYY-MM-DD]
 *       [--only sec-form-d,gc-news] [--max-sec 2500] [--max-pages 150] [--dry-run]
 *       [--federal-index <leads.jsonl>] [--dir research] [--cache research-cache]
 *   npx tsx scripts/research/radar.ts status
 *   npx tsx scripts/research/radar.ts cohort [--add <recordId> ...] [--sync]
 *
 * sweep  reads the enabled sources since the last sweep and writes
 *        research-cache/radar/<stamp>/leads.{json,md}.
 * status prints the last sweeps and where the next one starts.
 * cohort manages docs/verification/radar/{cards,records}.json, the owner's radar review page:
 *        --add lists new proposed records (rounds) for the page; --sync drops records that are no
 *        longer proposed (decided by the owner) and cards left without records. Then run
 *        `npm run candef -- check --cohort radar`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadResearchCorpus } from "../../pipeline/research/load";
import { addDays, loadState, sweep } from "../../pipeline/research/radar/sweep";

interface Card {
  card: string;
  name: string;
  website: string;
  orgSlugs: string[];
}

const [command, ...args] = process.argv.slice(2);
const has = (name: string) => args.includes(`--${name}`);
const flag = (name: string) => (has(name) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const numberFlag = (name: string) => (flag(name) ? Number(flag(name)) : undefined);
const cache = resolve(flag("cache") ?? "research-cache");

function corpusOrThrow() {
  const { corpus } = loadResearchCorpus(resolve(flag("dir") ?? "research"));
  if (!corpus) throw new Error("research/ does not validate; run `candef validate` first");
  return corpus;
}

async function sweepCommand() {
  const corpus = corpusOrThrow();
  // Default lead index: the shared cache, then the grant-ask worktree next to this one.
  const federalIndexFile =
    flag("federal-index") ??
    [
      resolve(cache, "grant-ask/index/leads.jsonl"),
      resolve("../candef-wt-ask/research-cache/grant-ask/index/leads.jsonl"),
    ].find(existsSync);
  const { leads, stats, dir } = await sweep({
    corpus,
    cacheDir: cache,
    // Local calendar date (an evening sweep in Canada is already "tomorrow" in UTC).
    today: flag("today") ?? new Date().toLocaleDateString("en-CA"),
    since: flag("since"),
    until: flag("until"),
    only: flag("only")?.split(","),
    maxSecRequests: numberFlag("max-sec"),
    maxPages: numberFlag("max-pages"),
    federalIndexFile,
    dryRun: has("dry-run"),
    log: console.log,
  });
  const count = (relevance: string, round: boolean) =>
    leads.filter((l) => l.relevance === relevance && (l.kind === "private_round") === round).length;
  console.log(
    `\nLeads: ${count("existing", true)} round(s) at CANDEF companies, ${count("existing", false)} announcement(s) naming CANDEF companies, ${count("candidate", true)} new Canadian filer(s), ${count("candidate", false)} in-scope announcement(s). ${stats.requests} requests.`,
  );
  if (!federalIndexFile)
    console.log("(No federal lead index found: new filers are not checked for federal rows.)");
  console.log(dir ? `Lead list: ${resolve(dir, "leads.md")}` : "(dry run: nothing written)");
}

function statusCommand() {
  const { sec, gcnews, sweeps } = loadState(cache);
  const last = sec.lastCompleteDate;
  console.log(
    `Form D: last complete index day ${last ?? "none"}; next sweep starts ${last ? addDays(last, 1) : "7 days back"}.`,
  );
  console.log(`Government news: last read ${gcnews.lastRunDate ?? "never"}.`);
  console.log(`Filers cached: ${Object.keys(sec.ciks).length}; filings seen: ${sec.seen.length}.`);
  for (const w of sweeps.slice(-5))
    console.log(`  ${w.at}: ${w.leads} lead(s) (${w.since} to ${w.until}) -> ${w.dir}`);
}

function cohortCommand() {
  const corpus = corpusOrThrow();
  const cohortDir = resolve("docs/verification/radar");
  const read = <T>(file: string, missing: T): T => {
    const path = resolve(cohortDir, file);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : missing;
  };
  const write = (file: string, value: unknown) => {
    mkdirSync(cohortDir, { recursive: true });
    writeFileSync(resolve(cohortDir, file), JSON.stringify(value, null, 2) + "\n");
  };
  const cards = read<Card[]>("cards.json", []);
  const { note, recordIds: listed } = read<{ note?: string; recordIds: string[] }>("records.json", {
    recordIds: [],
  });
  // Record id -> owning organization and state.
  const owner = new Map(
    [
      ...corpus.rounds.map((r) => ({ ...r, orgId: r.companyId })),
      ...corpus.assertions.map((a) => ({ ...a, orgId: a.subjectId })),
    ].map(({ id, orgId, verification }) => [id, { orgId, verification }]),
  );
  const added = has("add")
    ? args.slice(args.indexOf("--add") + 1).filter((a) => !a.startsWith("--"))
    : [];
  for (const id of added) {
    const state = owner.get(id)?.verification;
    if (!state) throw new Error(`unknown record ${id}`);
    if (state !== "proposed") throw new Error(`${id} is ${state}, not proposed`);
  }
  const wanted = [...new Set([...listed, ...added])];
  const dropped = has("sync")
    ? wanted.filter((id) => owner.get(id)?.verification !== "proposed")
    : [];
  const recordIds = wanted.filter((id) => !dropped.includes(id));
  // One card per organization that still has a listed record.
  let last = Math.max(0, ...cards.map((c) => Number(/^R(\d+)/.exec(c.card)?.[1] ?? 0)));
  const next = [...new Set(recordIds.map((id) => owner.get(id)!.orgId))].map((orgId): Card => {
    const { slug, name } = corpus.organizations.find((o) => o.id === orgId)!;
    return (
      cards.find((c) => c.orgSlugs.includes(slug)) ?? {
        card: `R${String(++last).padStart(2, "0")}-${slug}`,
        name,
        website: "(radar cohort: new records only)",
        orgSlugs: [slug],
      }
    );
  });
  if (added.length || has("sync")) {
    write("cards.json", next);
    write("records.json", {
      note:
        note ??
        "Rounds radar review list (P-68): proposed records added by radar runs, shown on the radar review page (candef check --cohort radar). Managed by scripts/research/radar.ts cohort.",
      recordIds,
    });
  }
  console.log(
    `Radar review list: ${recordIds.length} record(s) across ${next.length} compan(ies).`,
  );
  if (dropped.length) console.log(`Dropped (no longer proposed): ${dropped.join(", ")}`);
  for (const c of next) console.log(`  ${c.card}: ${c.name}`);
}

if (command === "sweep") await sweepCommand();
else if (command === "status") statusCommand();
else if (command === "cohort") cohortCommand();
else {
  console.error("usage: radar.ts sweep | status | cohort [--add <recordId> ...] [--sync]");
  process.exitCode = 1;
}
