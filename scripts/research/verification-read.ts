/**
 * One-time verification read (P-61): checks the records that cite a source against the live page
 * (or a page the owner saved) and keeps only hashes and match offsets, never text.
 *
 *   npx tsx scripts/research/verification-read.ts <sourceId> [--file <saved page or pdf>]
 *       [--dir research] [--cache research-cache]
 *
 * Writes research-cache/verification-reads/<sourceId>.json (gitignored). Read-only on research/.
 * robots.txt is respected; a page that refuses (HTTP 403, a block page) is reported, not bypassed.
 */
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { loadResearchCorpus } from "../../pipeline/research/load";
import { verificationRead } from "../../pipeline/research/verificationRead";
import { args, cache, flag, researchDir } from "./cli";

const sourceId = args.find((a) => a.startsWith("src_"));
if (!sourceId) {
  console.error("usage: verification-read.ts <sourceId> [--file <path>]");
  process.exit(1);
}
const { corpus } = loadResearchCorpus(researchDir);
if (!corpus) throw new Error("research/ does not validate");
const file = flag("file");
const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".html": "text/html",
  ".htm": "text/html",
};
const out = await verificationRead(corpus, sourceId, {
  cacheDir: cache,
  file: file
    ? {
        bytes: readFileSync(resolve(file)),
        type: TYPES[extname(file).toLowerCase()] ?? "text/plain",
      }
    : undefined,
});
console.log(
  `${out.url}\n  read ${out.readAt} (${out.method}), text sha256 ${out.textSha256.slice(0, 12)}…, ${out.textLength} chars`,
);
for (const [id, { parts }] of Object.entries(out.records)) {
  const missing = parts.filter((p) => !p.found);
  console.log(`  ${id}: ${parts.length - missing.length}/${parts.length} value(s) found`);
  for (const p of missing) console.log(`      NOT FOUND ${p.part} "${p.value}"`);
}
console.log(`  entity names on the page: ${JSON.stringify(out.entityNamed)}`);
