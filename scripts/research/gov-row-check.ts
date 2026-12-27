/**
 * Runs the existing government-claim verifier once and saves a compact result for the owner review
 * workspace: per agreement, whether every recorded value equals the cited dataset row, and the key
 * fields of that row, so the owner compares the claim with the row without opening a 2 GB CSV.
 *
 *   npx tsx scripts/research/gov-row-check.ts [--data research-cache/gov-data/<date>]
 *
 * Writes research-cache/review/gov-check-<date>.json (gitignored; open-data row fields, never
 * committed). Read-only on research/. It uses only the verifier's exported functions; it does not
 * change the importer, the verifier or the agreement schema.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseLocator } from "../../pipeline/ingest/gov/locators";
import { referenceColumn, statedBy, type Row } from "../../pipeline/ingest/gov/tbs";
import { datasetFlag, runAsScript, unique } from "../../pipeline/ingest/gov/util";
import type { GovCheckFile, GovCheckRow } from "../../pipeline/research/govCheck";
import { loadResearchCorpus } from "../../pipeline/research/load";
import {
  collectCitedRefs,
  kindOf,
  loadRawRows,
  verifyAgreement,
} from "../../pipeline/research/verifyGovClaims";

function shownRow(row: Row): GovCheckRow {
  const grant = "ref_number" in row ? row : null;
  const contract = "reference_number" in row ? row : null;
  const { company, total, startOn, endOn } = statedBy(row);
  const postal = grant ? grant.recipient_postal_code : contract!.vendor_postal_code;
  return {
    reference: grant ? grant.ref_number : contract!.reference_number,
    amendment: grant && String(grant.amendment_number),
    reportedName: company,
    operatingName: grant?.recipient_operating_name || null,
    businessNumber: grant?.recipient_business_number || null,
    postalArea: postal.slice(0, 3) || null,
    department: row.owner_org_title,
    program: grant?.prog_name_en || null,
    value: total,
    start: startOn ?? contract?.contract_date ?? null,
    end: endOn,
  };
}

runAsScript(import.meta.url, async (args) => {
  const data = datasetFlag(
    args,
    "Government dataset folder not found (research-cache/gov-data/<date>).",
  );
  const { corpus } = loadResearchCorpus("research");
  if (!corpus) throw new Error("research/ does not load; run `candef validate`.");
  const rows = await loadRawRows(
    join(data, "contracts.csv"),
    join(data, "grants.csv"),
    collectCitedRefs(corpus.agreements),
  );

  const counts = { match: 0, findings: 0 };
  const results: GovCheckFile["results"] = {};
  for (const a of corpus.agreements) {
    const kind = kindOf(a);
    if (!kind) continue;
    // Older evidence may cite several rows in one locator.
    const locators = a.evidence.flatMap((e) => e.locator.split(/;\s+(?=ref)/));
    const shown = locators.map(parseLocator).flatMap((fields) => {
      const cited: Row[] = rows[kind].get(fields?.get(referenceColumn[kind]) ?? "") ?? [];
      const amendment = kind === "grants" ? fields?.get("amendment_number") : undefined;
      return cited.filter(
        (row) =>
          amendment === undefined ||
          ("amendment_number" in row && String(row.amendment_number) === amendment),
      );
    });
    const findings = verifyAgreement(a, rows).map((f) => f.field);
    const verdict = findings.length ? "findings" : "match";
    counts[verdict]++;
    results[a.id] = { verdict, findings, rows: unique(shown).slice(0, 6).map(shownRow) };
  }

  const sums = join(data, "SHA256SUMS");
  const file: GovCheckFile = {
    format: "candef-gov-row-check",
    version: 1,
    dataset: basename(data),
    datasetChecksums: (existsSync(sums) ? readFileSync(sums, "utf8") : "")
      .trim()
      .split("\n")
      .slice(0, 4),
    checkedAt: new Date().toISOString(),
    results,
  };
  const out = resolve("research-cache", "review");
  mkdirSync(out, { recursive: true });
  const path = join(out, `gov-check-${file.dataset}.json`);
  writeFileSync(path, JSON.stringify(file));
  console.log(
    `gov row check → ${path}: ${counts.match} agreements match their rows, ${counts.findings} have findings`,
  );
});
