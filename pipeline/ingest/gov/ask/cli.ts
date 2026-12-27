/**
 * grant-ask: finds companies with a plausible defence, security or space link in the federal grants
 * and contracts data. A judge reads every company profile (no topic keyword decides what it sees);
 * a safety net keeps any company with a structured defence signal. Leads only: all output stays in
 * research-cache/grant-ask/ and nothing is written under research/.
 *
 *   npm run grant-ask -- profiles --grants <grants.csv> --contracts <contracts.csv> --out <dir>
 *   npm run grant-ask -- estimate --profiles <dir>/profiles.jsonl [--model claude-haiku-5-5]
 *   npm run grant-ask -- export   --profiles <dir>/profiles.jsonl --out <chunks dir> [--limit N --seed S]
 *   npm run grant-ask -- export   --profiles <dir>/profiles.jsonl --out <chunks dir> --start 0 --count 10000 --size 100
 *   npm run grant-ask -- status   --dir <chunks dir>
 *   npm run grant-ask -- ingest-md --dir <chunks dir> --file <export.md> [--force]
 *   npm run grant-ask -- pool --dir <chunks dir> --providers <providers.json> [--keys <keys.env>] [--limit-chunks N]
 *   npm run grant-ask -- index    [--profiles <profiles.jsonl> --triage <triage.jsonl> --out <dir>]
 *   npm run grant-ask -- merge    --dirs <batch1>,<batch2> --out <dir>
 *   npm run grant-ask -- import   --dir <chunks dir> --profiles <dir>/profiles.jsonl
 *   npm run grant-ask -- triage   --profiles <dir>/profiles.jsonl --out <dir> --max-usd 10 --yes
 *   npm run grant-ask -- report   --triage <dir>/triage.jsonl
 *
 * `triage` calls a paid model and refuses unless CANDEF_JUDGE_API_KEY is set, a spending cap is given
 * and --yes is passed; the key is never printed or stored.
 */
import { appendFileSync, createReadStream, existsSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { random } from "../../../demo/records";
import { loadResearchCorpus } from "../../../research/load";
import { businessNumberRoot } from "../../../research/names";
import { readCsv } from "../csv";
import { assertCacheDir } from "../output";
import { runAsScript } from "../util";
import { anthropicClient, ApiTriageJudge, BudgetExceeded, estimateCost, PRICES } from "./api";
import { ingestMarkdown, ingestReport } from "./ingestMd";
import { buildIndex } from "./leadIndex";
import { chunkStatus, exportChunks, importVerdicts } from "./manual";
import { loadProviders, parseKeysFile, runPool } from "./pool";
import { ProfileBuilder, type CompanyProfile } from "./profiles";
import type { KnownNumbers } from "./signals";
import { formatProfile, runTriage, type TriageRecord } from "./triage";
import { jsonl, readJsonl, tally } from "./util";

function loadKnown(root: string): KnownNumbers {
  const assertions = loadResearchCorpus(join(root, "research")).corpus?.assertions ?? [];
  const numbers = assertions.map((a) => {
    const v = a.value as { system?: string; value?: string } | null;
    return a.predicate === "registry_id" && v?.system === "cra-bn"
      ? businessNumberRoot(v.value)
      : null;
  });
  return new Set(numbers.filter((n) => n !== null));
}

/** A seeded sample, so a run can be repeated exactly. */
export function sample<T>(items: T[], n: number, seed: number): T[] {
  const { int } = random(seed);
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = int(0, i);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a.slice(0, n);
}

/** An ordered slice (profiles are sorted by key), so batches of a run never overlap. */
export function sliceProfiles<T>(items: T[], start: number, count: number): T[] {
  if (!(start >= 0) || !(count > 0))
    throw new Error("--start must be 0 or more and --count above 0");
  return items.slice(start, start + count);
}

export function reportText(records: TriageRecord[]): string {
  const by = (key: (r: TriageRecord) => string) => {
    const counts: Record<string, number> = {};
    tally(counts, records.map(key));
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `  ${k}: ${n}`);
  };
  return [
    `${records.length} companies`,
    "by verdict:",
    ...by((r) => r.verdict),
    "by status:",
    ...by((r) => r.status),
    "safety-net signals:",
    ...by((r) => r.signals.join("; ") || "none").slice(0, 10),
  ].join("\n");
}

/** The first `n` pending chunks, for a status line. */
const upTo = (n: number, files: string[]) => files.slice(0, n).join(", ") || "none";

const text = { type: "string" } as const;

export async function main(argv: string[], root = process.cwd()): Promise<number> {
  const [cmd, ...args] = argv;
  const { values: v } = parseArgs({
    args,
    options: {
      grants: text,
      contracts: text,
      out: text,
      dir: text,
      profiles: text,
      triage: text,
      model: { ...text, default: "claude-haiku-5-5" },
      batch: { ...text, default: "50" },
      size: { ...text, default: "50" },
      limit: text,
      start: text,
      count: text,
      dirs: text,
      seed: { ...text, default: "1" },
      "max-usd": text,
      yes: { type: "boolean", default: false },
      file: text,
      providers: text,
      keys: text,
      "limit-chunks": text,
      force: { type: "boolean", default: false },
    },
  });
  /** The value of a flag the command cannot run without. */
  const need = (flag: keyof typeof v & string, usage: string): string => {
    const value = v[flag];
    if (typeof value !== "string" || !value) throw new Error(`usage: ${usage}`);
    return value;
  };
  const inAsk = (path: string) => assertCacheDir(root, path, "grant-ask");
  const say = (line: string, code = 0) => {
    console.log(line);
    return code;
  };

  switch (cmd) {
    case "profiles": {
      const usage = "profiles --grants --contracts --out";
      const grants = need("grants", usage);
      const contracts = need("contracts", usage);
      const out = await inAsk(need("out", usage));
      const b = new ProfileBuilder();
      for await (const r of readCsv(createReadStream(resolve(grants)))) b.addGrant(r);
      for await (const r of readCsv(createReadStream(resolve(contracts)))) b.addContract(r);
      const profiles = b.finish();
      const stats = JSON.stringify({ ...b.stats, companies: profiles.length }, null, 2);
      await mkdir(out, { recursive: true });
      await writeFile(join(out, "profiles.jsonl"), jsonl(profiles));
      await writeFile(join(out, "stats.json"), stats);
      return say(stats);
    }
    case "report":
      return say(
        reportText(await readJsonl(resolve(need("triage", "report --triage <triage.jsonl>")))),
      );
    case "status": {
      const st = await chunkStatus(await inAsk(need("dir", "status --dir <chunks dir>")));
      const partial = st.partial.length
        ? `; incomplete verdict files: ${st.partial.join(", ")}`
        : "";
      return say(
        `${st.done}/${st.total} chunks complete; next to judge: ${upTo(5, st.pending)}${partial}`,
      );
    }
    case "ingest-md": {
      const usage = "ingest-md --dir <chunks dir> --file <export.md>";
      const dir = await inAsk(need("dir", usage));
      const res = await ingestMarkdown(
        dir,
        await readFile(resolve(need("file", usage)), "utf8"),
        v.force,
      );
      const st = await chunkStatus(dir);
      const more = st.pending.length > 8 ? ` and ${st.pending.length - 8} more` : "";
      return say(
        `${ingestReport(res)}\n${st.done}/${st.total} chunks complete; still to judge: ${upTo(8, st.pending)}${more}`,
        res.rejected.length || res.unknown.length ? 1 : 0,
      );
    }
    case "pool": {
      const usage = "pool --dir <chunks dir> --providers <providers.json> [--keys <keys.env>]";
      const dir = await inAsk(need("dir", usage));
      const fileInAsk = async (file: string) => join(await inAsk(dirname(file)), basename(file));
      const providers = await fileInAsk(need("providers", usage));
      const log = (line: string) => {
        const out = `${new Date().toISOString()} ${line}`;
        console.log(out);
        appendFileSync(join(dir, "pool.log"), `${out}\n`);
      };
      const summary = await runPool({
        dir,
        keys: v.keys ? parseKeysFile(await readFile(await fileInAsk(v.keys), "utf8")) : {},
        providers: loadProviders(providers),
        limitChunks: Number(v["limit-chunks"] ?? 0),
        log,
      });
      log(`finished: ${JSON.stringify(summary)}`);
      return summary.failed.length ? 1 : 0;
    }
    case "index": {
      // Defaults are the real run: all profiles + merged triage -> research-cache/grant-ask/index/.
      const summary = await buildIndex({
        outDir: await inAsk(v.out ?? "research-cache/grant-ask/index"),
        profilesPath: resolve(v.profiles ?? "research-cache/grant-ask/full/profiles.jsonl"),
        triagePath: resolve(v.triage ?? "research-cache/grant-ask/all/triage.jsonl"),
        known: loadKnown(root),
      });
      return say(JSON.stringify(summary, null, 2));
    }
    case "merge": {
      const usage = "merge --dirs <a>,<b> --out <dir>";
      const dirs = need("dirs", usage).split(",");
      const out = await inAsk(need("out", usage));
      // The first record of a company wins.
      const merged = new Map<string, TriageRecord>();
      for (const d of dirs)
        for (const r of await readJsonl<TriageRecord>(join(await inAsk(d), "triage.jsonl")))
          if (!merged.has(r.key)) merged.set(r.key, r);
      const records = [...merged.values()];
      await mkdir(out, { recursive: true });
      await writeFile(join(out, "triage.jsonl"), jsonl(records));
      return say(`${records.length} companies merged\n${reportText(records)}`);
    }
  }

  // The other commands work on the profiles file, or on a sample or slice of it.
  const path = resolve(need("profiles", `${cmd} --profiles <profiles.jsonl>`));
  let profiles = await readJsonl<CompanyProfile>(path);
  if (v.limit) profiles = sample(profiles, Number(v.limit), Number(v.seed));
  if (v.start !== undefined || v.count !== undefined)
    profiles = sliceProfiles(profiles, Number(v.start ?? 0), Number(v.count ?? profiles.length));
  const companies = `${profiles.length} companies`;

  switch (cmd) {
    case "estimate": {
      const texts = profiles.map((p, i) => formatProfile(p, i + 1));
      const e = estimateCost(texts, Number(v.batch), v.model);
      return say(
        `${companies}, ${v.model}: about ${e.inputTokens.toLocaleString()} input and ${e.outputTokens.toLocaleString()} output tokens, about $${e.usd.toFixed(2)} (estimate; known models: ${Object.keys(PRICES).join(", ")})`,
      );
    }
    case "export": {
      const out = await inAsk(need("out", "export --profiles --out"));
      const m = await exportChunks(profiles, out, Number(v.size));
      return say(`${companies} in ${m.chunks.length} chunk files`);
    }
    case "import": {
      const dir = await inAsk(need("dir", "import --dir <chunks dir> --profiles"));
      const { records, missing } = await importVerdicts(dir, profiles, loadKnown(root));
      await writeFile(join(dir, "triage.jsonl"), jsonl(records));
      return say(
        `${records.length} companies (${missing} unanswered, counted as unsure)\n${reportText(records)}`,
      );
    }
    case "triage": {
      const out = await inAsk(need("out", "triage --profiles --out --max-usd N --yes"));
      const cap = Number(v["max-usd"]);
      if (!v.yes || !(cap > 0))
        throw new Error(
          "this spends money: pass --max-usd <dollars> and --yes (see `estimate` first)",
        );
      const judge = new ApiTriageJudge(await anthropicClient(v.model), v.model, cap);
      const file = join(out, "triage.jsonl");
      const saved = existsSync(file) ? await readJsonl<TriageRecord>(file) : [];
      let done: TriageRecord[];
      try {
        done = await runTriage(profiles, judge, {
          batchSize: Number(v.batch),
          known: loadKnown(root),
          cache: new Map(saved.map((r) => [r.key, r])),
          onBatch: (judged, total, soFar) => {
            console.log(`judged ${judged}/${total}, spent $${judge.spentUsd.toFixed(4)}`);
            writeFileSync(file, jsonl(soFar));
          },
        });
      } catch (e) {
        if (!(e instanceof BudgetExceeded)) throw e;
        console.error(e.message);
        return 2;
      } finally {
        console.log(`API calls: ${judge.calls}, spent about $${judge.spentUsd.toFixed(4)}`);
      }
      await writeFile(file, jsonl(done));
      return say(reportText(done));
    }
  }
  throw new Error("commands: profiles, estimate, export, import, triage, report");
}

runAsScript(import.meta.url, main);
