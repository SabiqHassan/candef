/**
 * Prints the full raw TBS rows for given references, so a researcher can read the recipient or
 * vendor name, address, program, title and dates before citing a row. Read-only; one pass over each
 * local file. Output goes to the terminal only (open-data rows are never committed).
 *
 *   npx tsx scripts/research/show-gov-rows.ts <ref> [<ref> …] [--data research-cache/gov-data/<date>]
 *
 * A reference is a grants `ref_number` or a contracts `reference_number`.
 */
import { join } from "node:path";
import { readColumns } from "../../pipeline/ingest/gov/csv";
import { referenceColumn } from "../../pipeline/ingest/gov/tbs";
import { datasetFlag, runAsScript } from "../../pipeline/ingest/gov/util";

const shownColumns = {
  grants: [
    "ref_number",
    "amendment_number",
    "recipient_type",
    "recipient_legal_name",
    "recipient_operating_name",
    "recipient_business_number",
    "recipient_city",
    "recipient_province",
    "recipient_postal_code",
    "prog_name_en",
    "agreement_title_en",
    "description_en",
    "agreement_value",
    "agreement_start_date",
    "agreement_end_date",
    "owner_org",
  ],
  contracts: [
    "reference_number",
    "procurement_id",
    "vendor_name",
    "vendor_postal_code",
    "contract_date",
    "description_en",
    "contract_period_start",
    "delivery_date",
    "contract_value",
    "original_value",
    "amendment_value",
    "comments_en",
    "owner_org",
  ],
};

runAsScript(import.meta.url, async (args) => {
  const refs = new Set(args.filter((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--data"));
  if (!refs.size) throw new Error("usage: show-gov-rows.ts <ref> [<ref> …] [--data <dir>]");
  const data = datasetFlag(args);
  for (const kind of ["grants", "contracts"] as const) {
    const columns = shownColumns[kind];
    for await (const row of readColumns(join(data, `${kind}.csv`), columns)) {
      if (!refs.has((row[referenceColumn[kind]] ?? "").trim())) continue;
      const cells = columns
        .map((column) => [column, (row[column] ?? "").trim().slice(0, 240)])
        .filter(([, text]) => text);
      console.log(kind === "grants" ? "G" : "C", JSON.stringify(Object.fromEntries(cells)));
    }
  }
});
