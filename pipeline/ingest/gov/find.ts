/**
 * Researcher lookup over the TBS proactive-disclosure CSVs (discovery, not matching).
 *
 *   npx tsx pipeline/ingest/gov/find.ts --name "kepler" [--name "…"] \
 *     [--contracts <contracts.csv>] [--grants <grants.csv>] [--owner dnd-mdn] [--program "defence"] [--json <out>]
 *
 * Prints every row whose vendor/recipient name contains one of the given names (case, accents and
 * punctuation ignored), with the row locator (`reference_number` / `ref_number` + amendment) a
 * researcher cites after reading the row. `--owner` and `--program` narrow by department code or
 * program-name substring and also work without `--name` (candidate discovery).
 *
 * A substring hit is NOT a match: the same name can be another company. Attach a row to an
 * organization only after checking the name AND a second identifier (postal code or BN).
 * Contact columns do not exist in these two datasets; nothing is written to Git.
 */
import { createReadStream, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { readCsv } from "./csv";
import { rowLocator } from "./locators";
import { isIndividual, recipientNames, sourceColumns, toRow } from "./tbs";
import type { Cells, DatasetKind } from "./tbs";
import { norm, runAsScript } from "./util";

/** Shown as well as the importer's own columns. */
const extraColumns = {
  contracts: ["solicitation_procedure", "number_of_bids", "country_of_vendor"],
  grants: ["recipient_city", "recipient_province"],
};
/** Read for the row's locator only. */
const unshown = new Set([
  "buyer_name",
  "owner_org_title",
  "description_fr",
  "comments_en",
  "comments_fr",
  "research_organization_name",
  "agreement_number",
]);

interface FindQuery {
  names: string[];
  owner?: string;
  program?: string;
}
/** True when the row's name fields contain any query name and it passes the optional filters. */
export function rowMatches(kind: DatasetKind, row: Cells, query: FindQuery): boolean {
  if (isIndividual(kind, row)) return false;
  if (query.owner && row.owner_org !== query.owner) return false;
  if (query.program && !norm(row.prog_name_en ?? "").includes(norm(query.program))) return false;
  const names = recipientNames(kind, row).map(norm).join(" | ");
  return !query.names.length || query.names.some((name) => names.includes(norm(name)));
}

export async function find(
  dataset: DatasetKind,
  input: AsyncIterable<string | Buffer>,
  query: FindQuery,
) {
  const columns = new Set([...sourceColumns[dataset], ...extraColumns[dataset]]);
  const hits = [];
  const nameColumn = dataset === "contracts" ? "vendor_name" : "recipient_legal_name";
  let hasNames = false;
  const wanted = (header: string) => {
    hasNames ||= header === nameColumn;
    return columns.has(header);
  };
  for await (const cells of readCsv(input, undefined, wanted)) {
    if (!rowMatches(dataset, cells, query)) continue;
    const locator = rowLocator(dataset, toRow[dataset](cells));
    const row = Object.fromEntries(Object.entries(cells).filter(([key]) => !unshown.has(key)));
    hits.push({ dataset, locator, row });
  }
  // "0 rows" from an empty or wrong file would read as "looked for and not found".
  if (!hasNames) throw new Error(`not a ${dataset} file: it has no ${nameColumn} column`);
  return hits;
}

function summary(dataset: DatasetKind, r: Cells): string {
  return dataset === "contracts"
    ? `${r.reference_number} | ${r.vendor_name} | ${r.vendor_postal_code || "-"} | ${r.owner_org} | ${r.contract_date} | value ${r.contract_value || "-"} (orig ${r.original_value || "-"}, amend ${r.amendment_value || "-"}) | ${r.description_en}`
    : `${r.ref_number}#${r.amendment_number} | ${r.agreement_type} | ${r.recipient_legal_name}${r.recipient_operating_name ? ` (${r.recipient_operating_name})` : ""} | BN ${r.recipient_business_number || "-"} | ${r.recipient_city}, ${r.recipient_province} ${r.recipient_postal_code || "-"} | ${r.owner_org} | ${r.prog_name_en} | ${r.agreement_value} ${r.foreign_currency_type || ""} | ${r.agreement_start_date}→${r.agreement_end_date}`;
}

async function main(args: string[]): Promise<number> {
  const text = { type: "string" } as const;
  const { values } = parseArgs({
    args,
    options: {
      name: { ...text, multiple: true, default: [] },
      contracts: text,
      grants: text,
      owner: text,
      program: text,
      json: text,
    },
  });
  const query = { names: values.name, owner: values.owner, program: values.program };
  if (!query.names.length && !query.owner && !query.program) {
    console.error("give at least one --name, --owner or --program");
    return 1;
  }
  if (query.names.some((name) => !norm(name))) {
    console.error("a --name needs a letter or a digit; without one it would match every row");
    return 1;
  }
  if (!values.contracts && !values.grants) {
    console.error("nothing to search: give --contracts <file>, --grants <file> or both");
    return 1;
  }
  const hits = [];
  for (const kind of ["contracts", "grants"] as const) {
    const path = values[kind];
    if (path) hits.push(...(await find(kind, createReadStream(path), query)));
  }
  for (const { dataset, row } of hits) console.log(`${dataset}: ${summary(dataset, row)}`);
  console.log(
    `${hits.length} rows (discovery only: confirm name AND postal code or BN before use)`,
  );
  if (values.json) writeFileSync(values.json, JSON.stringify(hits, null, 2));
  return 0;
}
runAsScript(import.meta.url, main);
