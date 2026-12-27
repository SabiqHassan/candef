import type { ContractRow, GrantRow } from "./tbs";

export interface ChainIssue {
  code: string;
  row: number;
  reason: string;
}
const contractIssues = {
  missing_original: "No original disclosure; running-total arithmetic cannot be established",
  chronology_ambiguous:
    "Same reporting period/date; fingerprint order is deterministic but does not establish chronology",
  arithmetic_mismatch:
    "Previous disclosed total plus signed amendment differs from disclosed total; source values retained",
  incomplete_arithmetic: "Missing total or delta; no zero or inferred delta substituted",
  repeated_original:
    "Another original in the same contract history; possible revision or identifier reuse",
};
const grantIssues = {
  missing_original: "Amendment zero absent; original amount remains unknown",
  repeated_amendment: "Repeated amendment number; conflicting disclosures require review",
  amendment_gap: "Missing intermediate amendment; replacement totals are retained, never summed",
  missing_total: "Replacement total not disclosed",
  date_reversal: "Amendment dates disagree with sequence numbers",
};

/** Exact decimal sum; used for checks only, never for choosing an agreement's value. */
export function decimalSum(values: string[]): string {
  const scale = Math.max(0, ...values.map((v) => v.split(".")[1]?.length ?? 0));
  const sum = values.reduce((total, value) => {
    const [whole, fraction = ""] = value.split(".");
    return total + BigInt(whole + fraction.padEnd(scale, "0"));
  }, 0n);
  const digits = String(sum < 0n ? -sum : sum).padStart(scale + 1, "0");
  const point = digits.length - scale;
  const fraction = digits.slice(point).replace(/0+$/, "");
  return `${sum < 0n ? "-" : ""}${digits.slice(0, point)}${fraction && `.${fraction}`}`;
}
/** An amount however it is written: "250000.0" and "250000" are equal; not stated stays null. */
export const decimal = (value: string | null): string | null => value && decimalSum([value]);

export function auditContractChain(rows: ContractRow[]): ChainIssue[] {
  const issues: ChainIssue[] = [];
  const add = (code: keyof typeof contractIssues, row: number) =>
    issues.push({ code, row, reason: contractIssues[code] });
  let complete = rows[0]?.instrument_type !== "A";
  if (!complete) add("missing_original", 0);
  rows.forEach((r, i) => {
    const previous = rows[i - 1];
    const amendment = r.instrument_type === "A";
    if (
      previous?.reporting_period === r.reporting_period &&
      previous.contract_date === r.contract_date
    ) {
      complete = false;
      add("chronology_ambiguous", i);
    }
    if (r.contract_value === null || (amendment && r.amendment_value === null)) {
      complete = false;
      add("incomplete_arithmetic", i);
    } else if (
      amendment &&
      complete &&
      decimalSum([previous!.contract_value!, r.amendment_value!]) !== decimal(r.contract_value)
    )
      add("arithmetic_mismatch", i);
    if (previous && !amendment) add("repeated_original", i);
  });
  return issues;
}

export function auditGrantChain(rows: GrantRow[]): ChainIssue[] {
  const issues: ChainIssue[] = [];
  const add = (code: keyof typeof grantIssues, row: number) =>
    issues.push({ code, row, reason: grantIssues[code] });
  if (rows[0]?.amendment_number !== 0) add("missing_original", 0);
  rows.forEach((r, i) => {
    const previous = rows[i - 1];
    const step = previous ? r.amendment_number - previous.amendment_number : 1;
    if (step === 0) add("repeated_amendment", i);
    if (step > 1) add("amendment_gap", i);
    if (r.agreement_value === null) add("missing_total", i);
    if (previous?.amendment_date && r.amendment_date && r.amendment_date < previous.amendment_date)
      add("date_reversal", i);
  });
  return issues;
}
