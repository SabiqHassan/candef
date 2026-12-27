/**
 * Readable display of Treasury Board row locators (BACKLOG item 1). Display only: a stored locator is
 * never rewritten. Contract form: `reference_number=…;procurement_id=…;vendor_name=…;owner_org=…;
 * locator_version=1;row_sha256=…`; grant form: `ref_number=…;amendment_number=…;agreement_number=…;
 * recipient_legal_name=…;owner_org=…;locator_version=1;row_sha256=…`. Older unversioned locators
 * (`ref_number=…;amendment_number=0 (prog_name_en)`) are decoded without URL-decoding; anything else
 * returns null so the caller shows the raw text. Browser-safe: no Node imports.
 */
import type { OrgView } from "./schema/snapshot";

interface DecodedLocator {
  form: "contract" | "grant";
  fields: { label: string; value: string }[];
  /** The row's SHA-256 fingerprint, shown on demand. */
  fingerprint: string | null;
  raw: string;
}

/** Department name for a TBS `owner_org` code, when the corpus records one. */
export type DepartmentLookup = (code: string) => string | undefined;

const LABEL: Record<string, string> = {
  reference_number: "Reference number",
  ref_number: "Reference number",
  procurement_id: "Procurement ID",
  agreement_number: "Agreement number",
  vendor_name: "Vendor (as stated)",
  recipient_legal_name: "Recipient (as stated)",
  amendment_number: "Amendment number",
  owner_org: "Department",
};

const COLUMN: Record<string, string> = {
  prog_name_en: "programme name",
  agreement_title_en: "agreement title",
  agreement_start_date: "start date",
  agreement_end_date: "end date",
  agreement_value: "agreement value",
  description_en: "description",
  contract_value: "contract value",
  original_value: "original value",
  contract_date: "contract date",
  delivery_date: "delivery date",
};

/** Department names from published `tbs-owner-org` registry identifiers (unverified codes stay codes). */
export function departmentLookup(orgs: Iterable<OrgView>): DepartmentLookup {
  const names = new Map<string, string>();
  for (const o of orgs)
    for (const id of o.identifiers ?? [])
      if (id.system === "tbs-owner-org" && !names.has(id.value)) names.set(id.value, o.name);
  return (code) => names.get(code);
}

/** "C-2023-2024-Q2-00239" or "172-2025-2026-Q4-1040771" → "2023-2024, Q2" (TBS reference numbers embed it). */
export function reportingPeriod(reference: string): string | null {
  const m = /(?:^|-)(\d{4})-(\d{4})-Q([1-4])(?:-|$)/.exec(reference);
  return m && Number(m[2]) === Number(m[1]) + 1 ? `${m[1]}-${m[2]}, Q${m[3]}` : null;
}

export function decodeGovLocator(
  locator: string,
  departments: DepartmentLookup = () => undefined,
): DecodedLocator | null {
  // Older locators name the columns read in a trailing parenthesis.
  const [, body = "", columns] = /^(.*?)(?:\s+\(([^()]*)\))?$/s.exec(locator.trim()) ?? [];
  const versioned = /(^|;)locator_version=/.test(body);
  const values = new Map<string, string>();
  for (const part of body.split(";")) {
    const at = part.indexOf("=");
    const key = part.slice(0, at).trim();
    if (at < 1 || values.has(key)) return null;
    const value = part.slice(at + 1).trim();
    try {
      values.set(key, versioned ? decodeURIComponent(value) : value);
    } catch {
      return null;
    }
  }
  if (!values.has("reference_number") && !values.has("ref_number")) return null;
  if (versioned && values.get("locator_version") !== "1") return null;
  const fingerprint = values.get("row_sha256") ?? null;
  if (fingerprint !== null && !/^[a-f0-9]{64}$/.test(fingerprint)) return null;
  const form = values.has("reference_number") ? "contract" : "grant";
  values.delete("locator_version");
  values.delete("row_sha256");

  const fields = [...values].flatMap(([key, value]) => {
    const label = LABEL[key] ?? key;
    const department = key === "owner_org" && departments(value);
    if (department) return [{ label, value: `${department} (${value})` }];
    if (key === "amendment_number" && value === "0")
      return [{ label, value: "0 (original agreement)" }];
    const period = /^ref(erence)?_number$/.test(key) && reportingPeriod(value);
    return [{ label, value }, ...(period ? [{ label: "Reporting period", value: period }] : [])];
  });
  if (columns !== undefined) {
    const names = columns.split(/\s*,\s*/).map((c) => COLUMN[c] ?? c);
    fields.push({ label: "Fields read", value: names.join(", ") });
  }
  return { form, fields, fingerprint, raw: locator };
}
