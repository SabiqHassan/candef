import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { Agreement } from "../../src/domain/schema/corpus";
import { datasetDir, increment, runAsScript } from "../ingest/gov/util";
import { loadResearchCorpus } from "./load";
import { collectCitedRefs, loadRawRows, verifyCorpus } from "./verifyGovClaims";

async function main(args: string[]): Promise<number> {
  const text = { type: "string" } as const;
  const { values } = parseArgs({
    args,
    options: {
      data: text,
      proposals: text,
      "contracts-source": text,
      "grants-source": text,
      "counts-only": { type: "boolean", default: false },
    },
  });
  const { proposals, "contracts-source": contracts, "grants-source": grants } = values;
  if (proposals && (!contracts || !grants))
    throw new Error(
      "Proposal verification requires --contracts-source and --grants-source to bind local captures",
    );
  const data = datasetDir(values.data);
  if (!data) {
    console.log("Government claim check skipped: data folder absent.");
    return 0;
  }
  const { corpus, issues } = loadResearchCorpus("research");
  if (!corpus || issues.length) {
    console.error(`Cannot load research corpus: ${issues.length} issue(s).`);
    for (const issue of issues.slice(0, 50))
      console.error(`${issue.file}:${issue.path}: ${issue.message}`);
    return 1;
  }
  const agreements = proposals
    ? z.array(Agreement).parse(JSON.parse(readFileSync(proposals, "utf8")))
    : corpus.agreements;
  const rows = await loadRawRows(
    join(data, "contracts.csv"),
    join(data, "grants.csv"),
    collectCitedRefs(agreements),
  );
  const { agreementsChecked, findings } = verifyCorpus(agreements, rows, {
    strictLocators: true,
    datasetSources: { contracts, grants },
  });
  console.log(`Government agreements checked: ${agreementsChecked}; findings: ${findings.length}`);
  const counts: Record<string, number> = {};
  for (const { field } of findings) increment(counts, field.replace(/\[\d+\]/g, "[]"));
  for (const [type, count] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
    console.log(`  ${type}: ${count}`);
  if (!values["counts-only"])
    for (const finding of findings.slice(0, 50)) console.log(JSON.stringify(finding));
  return findings.length ? 1 : 0;
}
runAsScript(import.meta.url, main);
