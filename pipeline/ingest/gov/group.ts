import { append } from "../../../src/domain/collections";
import { Agreement } from "../../../src/domain/schema/corpus";
import { sha256 } from "../../compile/hash";
import { auditContractChain, auditGrantChain, type ChainIssue } from "./audit";
import type { CanadaBuysRow } from "./canadabuys";
import type { AgreementIdentity } from "./identity";
import { compare, rowFingerprint, rowLocator } from "./locators";
import type { MatchResult } from "./match";
import { statedBy, type ContractRow, type DatasetKind, type GrantRow, type Row } from "./tbs";
import { earliest, increment, unique } from "./util";

export interface MatchedRow<T> {
  row: T;
  match: MatchResult;
}
export interface GroupOptions {
  bodies: Record<string, string>;
  sourceId: string;
  date: string;
}
export interface RowWarning {
  dataset: DatasetKind | "canadabuys";
  reference: string;
  reason: string;
}
const emptyResult = () => ({
  agreements: [] as Agreement[],
  identities: [] as AgreementIdentity[],
  unmappedDepartments: {} as Record<string, number>,
  warnings: [] as RowWarning[],
});

const groupKey = (...parts: string[]) => JSON.stringify(parts);
const idFor = (prefix: string, key: string) => prefix + sha256(key).slice(0, 16);
const body = (options: GroupOptions, department: string): string | null =>
  (Object.hasOwn(options.bodies, department) && options.bodies[department]) || null;
const party = (role: string, orgId: string, reportedName: string) => ({
  orgId,
  role,
  evidenceStrength: "party_of_record",
  reportedName,
});
const externalIds = (system: string, values: string[]) =>
  unique(values.filter(Boolean)).map((value) => ({ system, value }));

function propose(options: GroupOptions, locators: string[], fields: object): Agreement {
  return Agreement.parse({
    epistemic: "sourced_fact",
    verification: "proposed",
    review: null,
    createdBy: "pipeline:tbs-import",
    evidence: locators.map((locator) => ({
      sourceId: options.sourceId,
      locator,
      locatorQuality: "metadata",
    })),
    programId: null,
    groupId: null,
    currency: "CAD",
    announcedOn: null,
    valueStatements: [],
    allocations: [],
    statusAsOf: { state: "unknown", asOf: options.date },
    ...fields,
  });
}
/** A disclosure in a file that numbers its amendments and states each replacement total. */
const numberedRow = (
  number: number,
  date: string | null,
  originalValue: string | null | undefined,
  totalValue: string | null,
  endOnAsStated: string | null,
) => ({
  reportingPeriod: `amendment ${number} (${date ?? ""})`,
  instrument: number === 0 ? "original" : "amendment",
  originalValue: originalValue ?? null,
  amendmentValue: null,
  totalValue,
  endOnAsStated,
});

interface Grouping<T> {
  dataset: RowWarning["dataset"];
  /** Rows with the same key are one agreement; a row without a key is left out. */
  keyOf: (row: T) => string | null;
  order: (a: T, b: T) => number;
  /** The rows, in order, that count towards the agreement; none when there is no agreement. */
  select?: (rows: MatchedRow<T>[]) => MatchedRow<T>[];
  /** The reference a warning about the group carries. */
  reference: (rows: T[]) => string;
  problem?: (rows: T[]) => string | false;
}
/** Confirmed rows grouped by agreement, in key order; a group with a problem is only a warning. */
function* agreementGroups<T>(
  matched: Iterable<MatchedRow<T>>,
  warnings: RowWarning[],
  { dataset, keyOf, order, select = (rows) => rows, reference, problem }: Grouping<T>,
) {
  const groups = new Map<string, MatchedRow<T>[]>();
  for (const entry of matched) {
    if (entry.match.status !== "confirmed" || !entry.match.orgId) continue;
    const key = keyOf(entry.row);
    if (key) append(groups, key, entry);
  }
  for (const [key, all] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const entries = select(all.sort((a, b) => order(a.row, b.row)));
    if (!entries.length) continue;
    const rows = entries.map((e) => e.row);
    const warn = (reason: string) => warnings.push({ dataset, reference: reference(rows), reason });
    const [orgId, another] = unique(entries.map((e) => e.match.orgId!));
    const refused = another
      ? "group has conflicting confirmed recipients; no proposal emitted"
      : problem?.(rows);
    if (refused) warn(refused);
    else yield { key, rows, first: rows[0]!, orgId: orgId!, warn };
  }
}
const identicalRows = (rows: Row[]): string | false =>
  unique(rows.map(rowFingerprint)).length < rows.length &&
  "group has identical source rows; locator is not unique; no proposal emitted";
const chainWarning = (issue: ChainIssue) =>
  `group ${issue.code} at row ${issue.row}: ${issue.reason}`;

/** Problems visible in one row, whether or not its recipient is matched. */
export function rowWarnings(row: Row): RowWarning[] {
  const contract = "reference_number" in row;
  const reasons: string[] = [];
  if (contract && row.contract_value?.startsWith("-")) reasons.push("negative contract_value");
  if (contract && row.instrument_type === "A" && row.amendment_value === null)
    reasons.push("amendment row has no amendment_value");
  if (statedBy(row).total === null)
    reasons.push(
      `missing ${contract ? "contract" : "agreement"}_value recorded as not stated (null), never as zero`,
    );
  return reasons.map((reason) => ({
    dataset: contract ? "contracts" : "grants",
    reference: contract ? row.reference_number : row.ref_number,
    reason,
  }));
}
export function foreignCurrency(row: GrantRow) {
  const currency = row.foreign_currency_type;
  if ((!currency || currency.toUpperCase() === "CAD") && row.foreign_currency_value === null)
    return [];
  return [
    {
      reference: row.ref_number,
      amendmentNumber: row.amendment_number,
      currency,
      value: row.foreign_currency_value,
    },
  ];
}

export function groupContracts(matched: Iterable<MatchedRow<ContractRow>>, options: GroupOptions) {
  const result = emptyResult();
  const departmentOf = (row: ContractRow) => row.owner_org || row.buyer_name;
  const buyerOf = (row: ContractRow) =>
    body(options, row.owner_org) ?? body(options, row.buyer_name);
  const groups = agreementGroups(matched, result.warnings, {
    dataset: "contracts",
    keyOf(row) {
      if (buyerOf(row))
        return row.procurement_id
          ? groupKey(departmentOf(row), row.procurement_id)
          : groupKey(departmentOf(row), "row-v1", rowFingerprint(row));
      increment(result.unmappedDepartments, departmentOf(row));
      return null;
    },
    order: (a, b) =>
      a.reporting_period.localeCompare(b.reporting_period) ||
      (a.contract_date ?? "").localeCompare(b.contract_date ?? "") ||
      compare(a.reference_number, b.reference_number) ||
      compare(rowFingerprint(a), rowFingerprint(b)),
    reference: ([first]) => first!.reference_number,
    problem: identicalRows,
  });
  for (const { key, rows, first, orgId, warn } of groups) {
    auditContractChain(rows).map(chainWarning).forEach(warn);
    const id = idFor("agr_tbs_c_", key);
    const legacyIds = rows.map((r) =>
      idFor("agr_tbs_c_", groupKey(departmentOf(r), r.procurement_id || r.reference_number)),
    );
    result.identities.push({
      id,
      legacyIds: unique(legacyIds).sort(compare),
      rowIds: rows.map((r) => `contracts:${rowFingerprint(r)}`),
      key,
      reason: first.procurement_id
        ? "same department-scoped procurement identifier"
        : "no procurement identifier: separate source row; batch reference is not an agreement",
    });
    const locators = rows.map((r) => rowLocator("contracts", r));
    const title = rows.map((r) => r.description_en || r.comments_en).find(Boolean) || "Contract";
    const isStandingOffer = rows.some((r) => r.instrument_type === "SOSA");
    const agreement = propose(options, locators, {
      id,
      family: "procurement",
      type: isStandingOffer ? "standing_offer" : "contract_award",
      title: title.slice(0, 200),
      externalIds: [
        ...externalIds("tbs-contracts:procurement_id", [first.procurement_id]),
        ...rows.map((r) => ({
          system: "tbs-contracts:reference_number",
          value: r.reference_number,
        })),
      ],
      parties: [
        party("buyer", buyerOf(first)!, first.owner_org_title || first.buyer_name),
        party("prime", orgId, first.vendor_name),
      ],
      disclosureRows: rows.map((r) => ({
        reportingPeriod: r.reporting_period,
        instrument: r.instrument_type === "A" ? "amendment" : "original",
        originalValue: r.original_value ?? r.contract_value,
        amendmentValue: r.instrument_type === "A" ? r.amendment_value : null,
        totalValue: r.contract_value,
        endOnAsStated: r.delivery_date,
      })),
      repayability: null,
      startOn: earliest(rows.map((r) => r.contract_period_start)),
    });
    result.agreements.push(agreement);
  }
  return result;
}

/** "O" rows are other transfer payments, not grants or contributions. */
const isTyped = (row: GrantRow) => row.agreement_type !== "O";
const agreementNumbers = (rows: GrantRow[]) =>
  externalIds(
    "tbs-grants:agreement_number",
    rows.map((r) => r.agreement_number),
  );
export function groupGrants(matched: Iterable<MatchedRow<GrantRow>>, options: GroupOptions) {
  const result = emptyResult();
  const groups = agreementGroups(matched, result.warnings, {
    dataset: "grants",
    keyOf(row) {
      if (!["G", "C", "O"].includes(row.agreement_type))
        throw new Error(`Unsupported agreement_type: ${row.agreement_type}`);
      if (body(options, row.owner_org))
        return row.ref_number
          ? groupKey(row.owner_org, row.ref_number)
          : groupKey(row.owner_org, "row-v1", rowFingerprint(row));
      increment(result.unmappedDepartments, row.owner_org);
      return null;
    },
    order: (a, b) =>
      a.amendment_number - b.amendment_number ||
      compare(a.amendment_date ?? "", b.amendment_date ?? "") ||
      compare(rowFingerprint(a), rowFingerprint(b)),
    // "O" rows are kept only as earlier history of an agreement that a later row re-types as G or C
    // (ISED SIF projects do this); any other O row is skipped.
    select(entries) {
      const firstTyped = entries.find(({ row }) => isTyped(row))?.row.amendment_number ?? -1;
      return entries.filter(({ row }) => isTyped(row) || row.amendment_number < firstTyped);
    },
    reference: ([first]) => first!.ref_number,
    problem: (rows) =>
      identicalRows(rows) ||
      (agreementNumbers(rows).length > 1 &&
        "group has conflicting agreement numbers under one reference; no proposal emitted") ||
      (unique(rows.filter(isTyped).map((r) => r.agreement_type)).length > 1 &&
        "group changes agreement_type; no proposal emitted"),
  });
  for (const { key, rows, first, orgId, warn } of groups) {
    auditGrantChain(rows).map(chainWarning).forEach(warn);
    const id = idFor("agr_tbs_g_", key);
    result.identities.push({
      id,
      legacyIds: [idFor("agr_tbs_g_", groupKey(first.owner_org, first.ref_number))],
      rowIds: rows.map((r) => `grants:${rowFingerprint(r)}`),
      key,
      reason: first.ref_number
        ? "same department-scoped grant reference; duplicate agreement numbers require separate reconciliation"
        : "missing grant reference: separate source row",
    });
    const locators = rows.map((r) => rowLocator("grants", r));
    const original = rows.find((r) => r.amendment_number === 0);
    const programmes = rows.map((r) => r.prog_name_en);
    const agreement = propose(options, locators, {
      id,
      family: "grant_contribution",
      type: rows.find(isTyped)!.agreement_type === "G" ? "grant" : "contribution",
      // Some amendment rows carry only the agreement number as the title; prefer a real title.
      title:
        rows.map((r) => r.agreement_title_en).find((t) => t && t !== first.agreement_number) ||
        first.agreement_title_en ||
        first.prog_name_en,
      externalIds: [
        { system: "tbs-grants:ref_number", value: first.ref_number },
        ...agreementNumbers(rows),
        ...externalIds("tbs-grants:program", programmes),
      ],
      parties: [
        party("funder", body(options, first.owner_org)!, first.owner_org_title || first.owner_org),
        party("recipient", orgId, first.recipient_legal_name),
      ],
      disclosureRows: rows.map((r) =>
        numberedRow(
          r.amendment_number,
          r.amendment_date || r.agreement_start_date,
          original?.agreement_value,
          r.agreement_value,
          r.agreement_end_date,
        ),
      ),
      repayability: "unknown",
      startOn: original?.agreement_start_date ?? earliest(rows.map((r) => r.agreement_start_date)),
    });
    result.agreements.push(agreement);
  }
  return result;
}

const canadaBuysStates = new Map([
  ["active", "stated_active"],
  ["expired", "stated_completed"],
]);
function canadaBuysType(instrumentType: string): string {
  const instrument = instrumentType.toLowerCase();
  if (/standing offer|supply arrangement/.test(instrument)) return "standing_offer";
  return instrument.includes("task authorization") ? "call_up" : "contract_award";
}
export function groupCanadaBuys(
  matched: Iterable<MatchedRow<CanadaBuysRow>>,
  options: GroupOptions,
) {
  const result = { ...emptyResult(), skippedCancelledGroups: 0 };
  const referenceOf = (row: CanadaBuysRow) => row.contractNumber || row.referenceNumber;
  const statusOf = (row: CanadaBuysRow) => row.status.toLowerCase();
  const groups = agreementGroups(matched, result.warnings, {
    dataset: "canadabuys",
    keyOf(row) {
      if (referenceOf(row)) return groupKey(row.contractingEntityName, referenceOf(row));
      const reason = "group has no contract or reference number; no proposal emitted";
      result.warnings.push({ dataset: "canadabuys", reference: "", reason });
      return null;
    },
    order: (a, b) =>
      a.amendmentNumber - b.amendmentNumber ||
      (a.amendmentDate ?? "").localeCompare(b.amendmentDate ?? "") ||
      a.referenceNumber.localeCompare(b.referenceNumber),
    select(entries) {
      if (statusOf(entries.at(-1)!.row) !== "cancelled") return entries;
      result.skippedCancelledGroups++;
      return [];
    },
    reference: (rows) => referenceOf(rows.at(-1)!),
  });
  for (const { key, rows, orgId } of groups) {
    const latest = rows.at(-1)!;
    const buyer = body(options, latest.contractingEntityName);
    if (!buyer) {
      increment(result.unmappedDepartments, latest.contractingEntityName, rows.length);
      continue;
    }
    const original = rows.find((r) => r.amendmentNumber === 0);
    const locators = rows.map(
      (r) => `contractNumber=${r.contractNumber};amendmentNumber=${r.amendmentNumber}`,
    );
    const identifiers = ["contractNumber", "solicitationNumber", "referenceNumber"] as const;
    const agreement = propose(options, locators, {
      createdBy: "pipeline:canadabuys-import",
      id: idFor("agr_cb_", key),
      family: "procurement",
      type: canadaBuysType(latest.instrumentType),
      title: (latest.title || "Contract").slice(0, 200),
      externalIds: identifiers.flatMap((field) =>
        externalIds(
          `canadabuys:${field}`,
          (field === "contractNumber" ? [latest] : rows).map((r) => r[field]),
        ),
      ),
      parties: [
        party("buyer", buyer, latest.contractingEntityName),
        party("prime", orgId, latest.supplierLegalName),
      ],
      disclosureRows: rows.map((r) =>
        numberedRow(
          r.amendmentNumber,
          r.amendmentDate || r.contractAwardDate,
          original?.contractAmount,
          r.totalContractValue,
          r.contractEndDate,
        ),
      ),
      currency: latest.currency,
      startOn: latest.contractStartDate,
      statusAsOf: {
        state: canadaBuysStates.get(statusOf(latest)) ?? "unknown",
        asOf: options.date,
      },
      repayability: null,
    });
    result.agreements.push(agreement);
  }
  return result;
}
