import { append } from "../../src/domain/collections";
import type { Agreement } from "../../src/domain/schema/corpus";
import { decimal } from "../ingest/gov/audit";
import { readColumns } from "../ingest/gov/csv";
import { locatorMatches, parseLocator } from "../ingest/gov/locators";
import { referenceColumn, sourceColumns, statedBy, toRow, validateHeader } from "../ingest/gov/tbs";
import type { DatasetKind, Row, TbsRows } from "../ingest/gov/tbs";
import { earliest, unique } from "../ingest/gov/util";
import { nameKey } from "./names";

/** Only claim-bearing fields are needed; verification never changes research records. */
export type GovAgreement = Pick<
  Agreement,
  "id" | "evidence" | "externalIds" | "parties" | "disclosureRows" | "startOn"
>;
type CitedRefs = Record<DatasetKind, Set<string>>;
export type RawRows = { [K in DatasetKind]: Map<string, TbsRows[K][]> };
interface Finding {
  agreementId: string;
  /** Empty for agreement-wide checks without a usable citation. */
  locator: string;
  /** Indexed claim path, or missingLocator / missingAgreementRows. */
  field: string;
  recorded: unknown;
  source: unknown;
}
interface VerifyOptions {
  strictLocators?: boolean;
  /** IDs registered for the exact local CSV captures selected by the operator. */
  datasetSources?: Partial<Record<DatasetKind, string>>;
}

export function kindOf({ id }: GovAgreement): DatasetKind | null {
  if (id.startsWith("agr_tbs_c_")) return "contracts";
  return id.startsWith("agr_tbs_g_") ? "grants" : null;
}
const citations = (agreement: GovAgreement, kind: DatasetKind) =>
  agreement.evidence.flatMap(({ locator }) => {
    const fields = parseLocator(locator);
    const reference = fields?.get(referenceColumn[kind]);
    return fields && reference !== undefined ? [{ locator, reference, fields }] : [];
  });

/** Reference sets are dataset-specific; department/name checks happen during verification. */
export function collectCitedRefs(agreements: readonly GovAgreement[]): CitedRefs {
  const refs: CitedRefs = { contracts: new Set(), grants: new Set() };
  for (const agreement of agreements) {
    const kind = kindOf(agreement);
    if (kind) for (const { reference } of citations(agreement, kind)) refs[kind].add(reference);
  }
  return refs;
}

/**
 * Each file is scanned once. Uncited rows are discarded before parsing or retention. `alsoRead` adds
 * columns outside the importer's list to the rows (they are not part of a row's fingerprint).
 */
export async function loadRawRows(
  contractsCsv: string,
  grantsCsv: string,
  refs: CitedRefs,
  alsoRead: Partial<Record<DatasetKind, string[]>> = {},
): Promise<RawRows> {
  async function scan<K extends DatasetKind>(kind: K, path: string) {
    const cited = new Map<string, TbsRows[K][]>();
    const extra = alsoRead[kind] ?? [];
    const rows = readColumns(path, [...sourceColumns[kind], ...extra], (headers) =>
      validateHeader(kind, headers),
    );
    for await (const cells of rows) {
      const reference = cells[referenceColumn[kind]]!.trim();
      if (!refs[kind].has(reference)) continue;
      const also = Object.fromEntries(extra.map((column) => [column, cells[column]]));
      append(cited, reference, { ...toRow[kind](cells), ...also });
    }
    return cited;
  }
  return {
    contracts: await scan("contracts", contractsCsv),
    grants: await scan("grants", grantsCsv),
  };
}

const claimedIn = {
  contracts: {
    department: "buyer",
    company: "prime",
    numberSystem: "tbs-contracts:procurement_id",
  },
  grants: {
    department: "funder",
    company: "recipient",
    numberSystem: "tbs-grants:agreement_number",
  },
};
/** Pure comparison of one imported TBS agreement against its cited, identity-matched rows.
 * No G/C type filter: O rows can be legitimate earlier history of a retyped grant.
 * Conflicting duplicate rows are reported as ambiguous rather than chosen by file order.
 */
export function verifyAgreement(
  agreement: GovAgreement,
  rawRows: RawRows,
  options: VerifyOptions = {},
): Finding[] {
  const kind = kindOf(agreement);
  if (!kind) return [];
  const { evidence, parties, externalIds, disclosureRows } = agreement;
  const claimed = claimedIn[kind];
  const cited = citations(agreement, kind);
  const versioned = cited.some((c) => c.fields.has("locator_version"));
  const findings: Finding[] = [];
  const everywhere = cited.map((c) => c.locator).join("; ");
  const add = (field: string, recorded: unknown, source: unknown, locator = everywhere) => {
    findings.push({ agreementId: agreement.id, locator, field, recorded, source });
  };
  const compare = (
    field: string,
    recorded: string | null,
    source: string | null,
    locator?: string,
  ) => {
    if (recorded !== source) add(field, recorded, source, locator);
  };
  if (cited.length !== evidence.length) add("invalidLocator", evidence.length, cited.length, "");
  const dataset = options.datasetSources?.[kind];
  if (dataset)
    evidence.forEach(({ sourceId, locator }, i) =>
      compare(`evidence[${i}].sourceId`, sourceId, dataset, locator),
    );

  const reportedNames = (role: string) =>
    parties.filter((p) => p.role === role).map((p) => p.reportedName);
  const departments = reportedNames(claimed.department);
  const companies = reportedNames(claimed.company).map(nameKey).filter(Boolean);
  const numbers = externalIds.filter((e) => e.system === claimed.numberSystem).map((e) => e.value);
  /** For older locators, which name a batch of rows rather than one. */
  function isSameAgreement(row: Row, amendment: string | undefined): boolean {
    const { company, number } = statedBy(row);
    return (
      departments.includes(row.owner_org_title) &&
      (kind === "contracts" && numbers.length
        ? numbers.includes(number)
        : companies.includes(nameKey(company))) &&
      (amendment === undefined ||
        (/^\d+$/.test(amendment) &&
          (!("amendment_number" in row) || row.amendment_number === Number(amendment))))
    );
  }
  const matches = cited.map(({ locator, reference, fields }) => {
    const strict = fields.has("locator_version") || options.strictLocators;
    const referenced: Row[] = rawRows[kind].get(reference) ?? [];
    const rows = referenced.filter((row) =>
      strict ? locatorMatches(fields, row) : isSameAgreement(row, fields.get("amendment_number")),
    );
    if (strict && rows.length > 1) add("nonUniqueLocator", locator, rows.length, locator);
    if (!rows.length) add("missingLocator", locator, null, locator);
    return { locator, rows };
  });
  const allRows = unique(matches.flatMap((m) => m.rows));
  if (!allRows.length) add("missingAgreementRows", agreement.id, null);

  disclosureRows.forEach((disclosure, i) => {
    const field = `disclosureRows[${i}]`;
    const amendment = /^amendment (\d+) \(.*\)$/.exec(disclosure.reportingPeriod)?.[1];
    const isDisclosed = (row: Row) =>
      "reference_number" in row
        ? row.reporting_period === disclosure.reportingPeriod
        : row.amendment_number === Number(amendment);
    let found = (versioned ? matches.slice(i, i + 1) : matches).flatMap(({ locator, rows }) =>
      rows.filter(isDisclosed).map((row) => ({ row, locator })),
    );
    if (!versioned) found = [...new Map(found.map((f) => [JSON.stringify(f.row), f])).values()];
    const [only] = found;
    if (!only) {
      add(`${field}.missingRow`, disclosure.reportingPeriod, null);
      return;
    }
    if (found.length > 1) {
      // Include only claim fields, never whole raw rows or source descriptions.
      add(`${field}.ambiguousRow`, disclosure.reportingPeriod, found.length);
      return;
    }
    const { row, locator } = only;
    const compareMoney = (
      name: "originalValue" | "amendmentValue" | "totalValue",
      source: string | null,
    ) => {
      const recorded = disclosure[name];
      if (decimal(recorded) !== decimal(source)) add(`${field}.${name}`, recorded, source, locator);
    };
    const { total, endOn } = statedBy(row);
    compareMoney("totalValue", total);
    compare(`${field}.endOnAsStated`, disclosure.endOnAsStated, endOn, locator);
    if (!("reference_number" in row)) return;
    if (versioned) compareMoney("originalValue", row.original_value ?? row.contract_value);
    const instrument = row.instrument_type === "A" ? "amendment" : "original";
    compare(`${field}.instrument`, disclosure.instrument, instrument, locator);
    if (instrument === "amendment") compareMoney("amendmentValue", row.amendment_value);
  });
  if (versioned && cited.length !== disclosureRows.length)
    add("citationRowCount", disclosureRows.length, cited.length);
  if (!allRows.length) return findings;

  const stated = allRows.map(statedBy);
  for (const { role, reportedName } of parties) {
    if (!["buyer", "funder", "prime", "recipient"].includes(role)) continue;
    const names = unique(
      stated.map((s) => (role === claimed.department ? s.department : s.company)),
    );
    const byKey = role === "prime" && kind === "contracts" && !versioned;
    if (
      !names.includes(reportedName) &&
      !(byKey && names.some((name) => nameKey(name) === nameKey(reportedName)))
    )
      add(`${role}.reportedName`, reportedName, names);
  }
  const compareStart = () => {
    const originals = allRows.filter((r) => "amendment_number" in r && r.amendment_number === 0);
    const rows = originals.length ? originals : allRows;
    compare("startOn", agreement.startOn, earliest(rows.map((r) => statedBy(r).startOn)));
  };
  if (kind === "grants") compareStart();
  externalIds.forEach(({ system, value }, i) => {
    if (system === claimed.numberSystem && !stated.some((s) => s.number === value))
      add(`externalIds[${i}].value`, value, unique(stated.map((s) => s.number)));
  });
  if (kind === "contracts") compareStart();
  return findings;
}

/** Pure corpus-level verification; use collectCitedRefs + loadRawRows for file IO. */
export function verifyCorpus(
  agreements: readonly GovAgreement[],
  rawRows: RawRows,
  options: VerifyOptions = {},
) {
  const government = agreements.filter((agreement) => kindOf(agreement) !== null);
  return {
    agreementsChecked: government.length,
    findings: government.flatMap((a) => verifyAgreement(a, rawRows, options)),
  };
}
