/**
 * Sets `captureId` on evidence items that cite the given sources, pointing at each source's latest
 * capture (docs/OVERNIGHT_2026-10-15.md task 1 step 3). Run only after checking that the record's
 * values were read in that capture. Evidence already bound to a capture is left alone. Government
 * dataset sources are refused: their agreements are bound through the registered dataset capture
 * and need no link: `candef check` reads the cited rows themselves.
 *
 *   npx tsx scripts/research/link-captures.ts <sourceId…> [--dry-run]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument, visit } from "yaml";
import { loadResearchCorpus } from "../../pipeline/research/load";

const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const { corpus } = loadResearchCorpus("research");
if (!corpus) throw new Error("research/ does not validate");
const latest = new Map<string, string>();
for (const id of args.filter((a) => !a.startsWith("--"))) {
  const s = corpus.sources.find((x) => x.id === id);
  if (!s) throw new Error(`unknown source ${id}`);
  if (s.kind === "gov_dataset") throw new Error(`${id} is a government dataset; see the header`);
  const capture = s.captures?.at(-1);
  if (!capture) throw new Error(`${id} has no capture`);
  latest.set(id, capture.id);
}
const dir = join("research", "orgs");
let total = 0;
for (const name of readdirSync(dir).filter((f) => f.endsWith(".yaml"))) {
  const file = join(dir, name);
  const doc = parseDocument(readFileSync(file, "utf8"));
  let linked = 0;
  visit(doc, {
    // `src: ["sourceId#locator"]` strings: insert `@captureId` after the source id.
    Scalar(_, node) {
      if (typeof node.value !== "string") return;
      const [, source = "", locator] = /^(src_[0-9a-f]+)(#[^]*)/.exec(node.value) ?? [];
      const capture = latest.get(source);
      if (!capture) return;
      node.value = `${source}@${capture}${locator}`;
      linked++;
    },
    // Object form `{ source, locator }`.
    Map(_, node) {
      const capture = latest.get(node.get("source") as string);
      if (!capture || node.get("capture")) return;
      node.set("capture", capture);
      linked++;
    },
  });
  if (!linked) continue;
  total += linked;
  console.log(`${name}: ${linked} evidence items`);
  if (!dry) writeFileSync(file, doc.toString());
}
console.log(`${total} evidence items ${dry ? "would be" : ""} linked`);
