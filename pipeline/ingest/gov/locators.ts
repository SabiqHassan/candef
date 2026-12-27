import { canonicalJson, sha256 } from "../../compile/hash";
import type { DatasetKind, Row, SourceCells } from "./tbs";

/** Code-point ordering, independent of OS locale. */
export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const byId = (a: { id: string }, b: { id: string }): number => compare(a.id, b.id);
/** A copy ordered by canonical text, whatever order the rows were read in. */
export const sortCanonical = <T>(rows: T[]): T[] =>
  rows
    .map((row) => ({ row, text: canonicalJson(row) }))
    .sort((a, b) => compare(a.text, b.text))
    .map(({ row }) => row);
export const digest = (value: unknown): string => sha256(canonicalJson(value));
/** v1 hashes original allowlisted cells, not column order, CSV quoting or line endings outside cells. */
export const rowFingerprint = (row: SourceCells): string =>
  digest({ version: 1, cells: row.sourceCells ?? row });

const locatorColumns = {
  contracts: ["reference_number", "procurement_id", "vendor_name", "owner_org"],
  grants: [
    "ref_number",
    "amendment_number",
    "agreement_number",
    "recipient_legal_name",
    "owner_org",
  ],
};
export function rowLocator(kind: DatasetKind, row: Row): string {
  return [
    ...locatorColumns[kind].map((column) => [column, String(row[column as keyof typeof row])]),
    ["locator_version", "1"],
    ["row_sha256", rowFingerprint(row)],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value!)}`)
    .join(";");
}
export function parseLocator(locator: string): Map<string, string> | null {
  const versioned = locator.includes("locator_version=1");
  const fields = new Map<string, string>();
  for (const part of locator.split(";")) {
    const at = part.indexOf("=");
    const key = part.slice(0, at).trim();
    if (at < 1 || fields.has(key)) return null;
    const value = part.slice(at + 1).trim();
    try {
      // Decode only versioned locators: legacy values may contain literal percent signs.
      fields.set(key, versioned ? decodeURIComponent(value) : value);
    } catch {
      return null;
    }
  }
  const valid =
    !fields.has("locator_version") ||
    (fields.get("locator_version") === "1" &&
      /^[a-f0-9]{64}$/.test(fields.get("row_sha256") ?? ""));
  return valid ? fields : null;
}

/** All declared locator fields must agree; fingerprints alone never excuse mismatched readable fields. */
export function locatorMatches(fields: Map<string, string>, row: Row): boolean {
  return [...fields].every(([key, value]) => {
    if (key === "locator_version") return true;
    if (key === "row_sha256") return value === rowFingerprint(row);
    return key in row && String(row[key as keyof typeof row] ?? "") === value;
  });
}
