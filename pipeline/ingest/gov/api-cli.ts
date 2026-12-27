/** Run: npx tsx pipeline/ingest/gov/api-cli.ts [gov-api] new-rows|lookup --help */
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { CkanClient } from "./api/client";
import {
  discoverResource,
  inspectLocal,
  lookup,
  newRows,
  PACKAGE_TITLES,
  parseQueries,
  periodKey,
} from "./api/discovery";
import type { DatasetKind } from "./tbs";
import { message, runAsScript } from "./util";

const HELP = `gov-api: read-only discovery leads, never evidence or records.
Usage: npx tsx pipeline/ingest/gov/api-cli.ts [gov-api] <command> [options]
  new-rows --since YYYY-YYYY-Qn
  lookup --names <JSON file>
Options:
  --dataset contracts|grants|all (default all)
  --contracts <CSV path>  --grants <CSV path>
  --contracts-package <CKAN package ID/slug>  --grants-package <ID/slug>
  --contracts-resource <resource ID>  --grants-resource <resource ID>
  --max-pages 1..50 (per dataset; default 50; 100 total hard cap)
  --page-size 1..1000 (default 1000)
  --terms-reviewed (owner has read the open.canada.ca terms and https://open.canada.ca/en/open-government-licence-canada)
CSV defaults: research-cache/gov-data/2026-10-13/{contracts,grants}.csv
Output: research-cache/gov-api/<timestamp>-<command>.json
Grants without reporting_period are explicitly unsupported for new-rows.
Names and BN roots are exact normalized discovery matches. Capped counts are lower bounds.`;

const text = { type: "string" } as const;
const bounded = (max: number) => z.coerce.number().int().min(1).max(max);
/** Our own errors, which never hold server bodies or CSV/JSON values. Anything else is withheld. */
const SAFE_ERROR =
  /^(Request refused|Request blocked|Client stopped|Access challenge|robots|API |HTTP |Owner must review|Network request|No unique exact-title|Package discovery|contracts:|grants:|Invalid reporting_period|Empty page|Invalid or repeated API|Expected plain JSON|CKAN action|Duplicate API schema|Response exceeds|Hard page cap)/;

export async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      since: { ...text, default: "" },
      names: { ...text, default: "" },
      dataset: { ...text, default: "all" },
      contracts: text,
      grants: text,
      "contracts-package": text,
      "grants-package": text,
      "contracts-resource": text,
      "grants-resource": text,
      "max-pages": { ...text, default: "50" },
      "page-size": { ...text, default: "1000" },
      "terms-reviewed": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (positionals[0] === "gov-api") positionals.shift();
  const [command] = z.tuple([z.enum(["lookup", "new-rows"])]).parse(positionals);
  const dataset = z.enum(["contracts", "grants", "all"]).parse(values.dataset);
  const paging = {
    maxPages: bounded(50).parse(values["max-pages"]),
    limit: bounded(1000).parse(values["page-size"]),
  };
  const { since } = values;
  if (command === "new-rows") periodKey(since);
  const queries =
    command === "lookup" ? parseQueries(JSON.parse(await readFile(values.names, "utf8"))) : [];
  const client = new CkanClient({ termsReviewed: values["terms-reviewed"] });

  async function discover(kind: DatasetKind) {
    const path = resolve(values[kind] ?? `research-cache/gov-data/2026-10-13/${kind}.csv`);
    // Inspect local periods before touching the network, including the unsupported grants case.
    const local = command === "new-rows" ? await inspectLocal(kind, createReadStream(path)) : null;
    if (local && !local.newestPeriod)
      return { kind, local, discovery: await newRows(client, "", kind, local, since) };
    const packageId = values[`${kind}-package`] ?? (await client.findPackage(PACKAGE_TITLES[kind]));
    const resource = await discoverResource(client, kind, packageId, values[`${kind}-resource`]);
    if (local && !resource.hasReportingPeriod) {
      const reason = "API has no reporting_period";
      return { kind, local, resource, status: "unsupported", reason, complete: false };
    }
    const discovery = local
      ? await newRows(client, resource.id, kind, local, since, paging)
      : await lookup(client, resource.id, kind, createReadStream(path), queries, paging);
    return { kind, local, resource, discovery };
  }

  const report = {
    version: 1,
    purpose: "discovery-only; leads are never evidence and never create records",
    generatedAt: new Date().toISOString(),
    command,
    fingerprintCaveat:
      "API JSON may coerce CSV cell formats. A nonmatching fingerprint is only a lead; re-download a dated fingerprinted file before citing. Offset paging is not a transactional snapshot and cannot find late rows in older periods.",
    datasets: [] as object[],
    stopped: false,
  };
  let exit = 0;
  for (const kind of dataset === "all" ? (["contracts", "grants"] as const) : [dataset]) {
    try {
      const result = await discover(kind);
      report.datasets.push(result);
      if (!result.discovery?.complete) exit = 2;
    } catch (caught) {
      const error = SAFE_ERROR.test(message(caught))
        ? message(caught)
        : "Discovery failed; inspect input schema/format locally (source values withheld)";
      report.datasets.push({ kind, status: "failed", complete: false, error });
      report.stopped = true;
      exit = 1;
      break;
    }
  }
  const directory = resolve("research-cache/gov-api");
  await mkdir(directory, { recursive: true });
  const output = join(directory, `${report.generatedAt.replace(/[:.]/g, "-")}-${command}.json`);
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(`Discovery report: ${output} (exit ${exit}; API results are leads only)`);
  return exit;
}

runAsScript(import.meta.url, () =>
  main().catch(() => {
    console.error(
      "gov-api: invalid arguments or unreadable input; use --help. Source values withheld.",
    );
    return 1;
  }),
);
