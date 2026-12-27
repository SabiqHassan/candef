import { z } from "zod";

export type DatasetKind = "contracts" | "grants";
/** Raw cells of one CSV record, keyed by column header. */
export type Cells = Record<string, string>;

const required = {
  contracts: [
    "reference_number",
    "vendor_name",
    "contract_value",
    "instrument_type",
    "reporting_period",
  ],
  grants: [
    "ref_number",
    "amendment_number",
    "recipient_legal_name",
    "agreement_value",
    "agreement_type",
  ],
};
export function assertColumns(dataset: string, needed: string[], headers: string[]): void {
  const missing = needed.filter((column) => !headers.includes(column));
  if (missing.length)
    throw new Error(`${dataset}: missing required columns: ${missing.join(", ")}`);
}
export const validateHeader = (kind: DatasetKind, headers: string[]): void =>
  assertColumns(kind, required[kind], headers);

export function parseMoney(raw: string, column = "money"): string | null {
  const cleaned = raw.trim().replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const parts = /^([+-]?)0*(\d+(?:\.\d+)?)$/.exec(cleaned);
  if (!parts) throw new Error(`Invalid ${column}: ${raw}`);
  return (parts[1] === "-" ? "-" : "") + parts[2]!;
}
/** A real calendar date, else null. */
export function parseDate(raw: string): string | null {
  const value = raw.trim();
  return z.regexes.date.test(value) ? value : null;
}
export function parseAmendment(raw: string | undefined, column: string): number {
  const text = (raw ?? "").trim();
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)))
    throw new Error(`Invalid ${column}: ${text}`);
  return Number(text);
}

interface ColumnSpec {
  text: readonly string[];
  dates: readonly string[];
  money: readonly string[];
}
export type ParsedCells<C extends ColumnSpec> = Record<C["text"][number], string> &
  Record<C["dates"][number] | C["money"][number], string | null>;
/** Trimmed text, valid calendar dates and exact decimal money; anything not stated is null. */
export function parseCells<C extends ColumnSpec>(
  columns: C,
  record: Cells,
  header: (column: string) => string = (column) => column,
): ParsedCells<C> {
  const cell = (column: string) => record[header(column)] ?? "";
  return Object.fromEntries([
    ...columns.text.map((column) => [column, cell(column).trim()]),
    ...columns.dates.map((column) => [column, parseDate(cell(column))]),
    ...columns.money.map((column) => [column, parseMoney(cell(column), header(column))]),
  ]) as ParsedCells<C>;
}

const columns = {
  contracts: {
    text: [
      "reference_number",
      "procurement_id",
      "vendor_name",
      "vendor_postal_code",
      "buyer_name",
      "description_en",
      "description_fr",
      "comments_en",
      "comments_fr",
      "instrument_type",
      "reporting_period",
      "owner_org",
      "owner_org_title",
    ],
    dates: ["contract_date", "contract_period_start", "delivery_date"],
    money: ["contract_value", "original_value", "amendment_value"],
  },
  grants: {
    text: [
      "ref_number",
      "agreement_type",
      "recipient_type",
      "recipient_business_number",
      "recipient_legal_name",
      "recipient_operating_name",
      "research_organization_name",
      "recipient_postal_code",
      "prog_name_en",
      "agreement_title_en",
      "agreement_number",
      "foreign_currency_type",
      "owner_org",
      "owner_org_title",
    ],
    dates: ["amendment_date", "agreement_start_date", "agreement_end_date"],
    money: ["agreement_value", "foreign_currency_value"],
  },
} as const;
const flatten = (spec: ColumnSpec) => [...spec.text, ...spec.dates, ...spec.money];
/** The importer's allowlist, which is also what a row fingerprint covers. No contact fields. */
export const sourceColumns: Record<DatasetKind, readonly string[]> = {
  contracts: flatten(columns.contracts),
  grants: [...flatten(columns.grants), "amendment_number"],
};
const sourceCells = (kind: DatasetKind, record: Cells): Cells =>
  Object.fromEntries(sourceColumns[kind].map((column) => [column, record[column] ?? ""]));

export interface SourceCells {
  sourceCells?: Cells;
}
export type ContractRow = SourceCells & ParsedCells<typeof columns.contracts>;
export type GrantRow = SourceCells &
  ParsedCells<typeof columns.grants> & { amendment_number: number };
export type Row = ContractRow | GrantRow;
export interface TbsRows {
  contracts: ContractRow;
  grants: GrantRow;
}
export function toContractRow(record: Cells): ContractRow {
  return {
    sourceCells: sourceCells("contracts", record),
    ...parseCells(columns.contracts, record),
  };
}
export function toGrantRow(record: Cells): GrantRow {
  const amendment_number = parseAmendment(record.amendment_number, "amendment_number");
  return {
    sourceCells: sourceCells("grants", record),
    ...parseCells(columns.grants, record),
    amendment_number,
  };
}
export const toRow: { [K in DatasetKind]: (record: Cells) => TbsRows[K] } = {
  contracts: toContractRow,
  grants: toGrantRow,
};

/** What a row of either file states about the agreement it is part of. */
export const statedBy = (row: Row) =>
  "reference_number" in row
    ? {
        department: row.owner_org_title || row.buyer_name,
        company: row.vendor_name,
        number: row.procurement_id,
        total: row.contract_value,
        startOn: row.contract_period_start,
        endOn: row.delivery_date,
      }
    : {
        department: row.owner_org_title || row.owner_org,
        company: row.recipient_legal_name,
        number: row.agreement_number,
        total: row.agreement_value,
        startOn: row.agreement_start_date,
        endOn: row.agreement_end_date,
      };

export const referenceColumn = { contracts: "reference_number", grants: "ref_number" } as const;
/** Individuals and sole proprietorships are people, not companies (D-17): never matched or named. */
export const isIndividual = (kind: DatasetKind, record: Record<string, unknown>): boolean =>
  kind === "grants" && String(record.recipient_type ?? "").trim() === "P";
export const recipientNames = (kind: DatasetKind, record: Partial<Cells>): string[] =>
  kind === "contracts"
    ? [record.vendor_name ?? ""]
    : [record.recipient_legal_name ?? "", record.recipient_operating_name ?? ""];
