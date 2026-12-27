/**
 * Writes the lead-search data the site loads: leads.json and, beside it, leads-rest.<hash>.json with
 * the leads that are not on the first screen. Older rest files are removed.
 *
 *   npm run leads:data -- --index <dir> --out public/data/research/leads.json --data-date 2026-10-13 [--tiers A]
 *   npm run leads:data -- --demo --out public/data/demo/leads.json
 *
 * `--index` is the folder `npm run grant-ask -- index` wrote (it holds search.jsonl); default
 * research-cache/grant-ask/index, or the CANDEF_LEADS_INDEX environment variable. Without an index
 * the real file is simply not written and the build ships without a leads page.
 * Nothing is written under research/.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { LeadTier } from "../../../../src/domain/leads/query";
import { demoLeadsFile } from "./siteDemo";
import { buildLeadsFile, siteFiles } from "./siteExport";
import { readJsonl } from "./util";

const text = { type: "string" } as const;
const { values: v } = parseArgs({
  options: { index: text, out: text, "data-date": text, tiers: text, demo: { type: "boolean" } },
});
const out = resolve(v.out ?? `public/data/${v.demo ? "demo" : "research"}/leads.json`);

async function researchLeads(indexDir: string) {
  const index = join(indexDir, "search.jsonl");
  if (!existsSync(index)) {
    const effect = existsSync(out)
      ? `the earlier ${out} stays as it is`
      : "the leads page will be absent from this build";
    console.log(`no lead index at ${indexDir}; ${effect}`);
    return null;
  }
  // The date of the government release the index was read from; never guessed.
  const dateFile = join(indexDir, "release-date.txt");
  const dataDate =
    v["data-date"] ?? (existsSync(dateFile) ? readFileSync(dateFile, "utf8").trim() : undefined);
  if (!dataDate)
    console.warn(
      "no --data-date and no release-date.txt beside the index: the leads page will say the release date is not recorded",
    );
  return buildLeadsFile(await readJsonl(index), {
    dataDate: dataDate ?? "unknown",
    tiers: (v.tiers ?? "A").split(",") as LeadTier[],
    isDemo: false,
  });
}

const file = v.demo
  ? demoLeadsFile()
  : await researchLeads(
      resolve(v.index ?? process.env.CANDEF_LEADS_INDEX ?? "research-cache/grant-ask/index"),
    );
if (file) {
  const folder = dirname(out);
  const name = basename(out, ".json");
  mkdirSync(folder, { recursive: true });
  for (const old of readdirSync(folder))
    if (old.startsWith(`${name}-rest.`)) rmSync(join(folder, old));
  for (const [part, content] of siteFiles(file, name)) writeFileSync(join(folder, part), content);
  console.log(`${file.meta.count} leads (tiers ${file.meta.tiers.join("")}) → ${out}`);
}
