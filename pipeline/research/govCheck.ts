/**
 * The automated row check shown beside each government agreement in the owner review workspace.
 *
 * `scripts/research/gov-row-check.ts` runs the existing claim verifier once and saves, per
 * agreement, whether every recorded value equals the cited dataset row, plus the key fields of that
 * row. The workspace reads that file (if present) so the owner compares a claim with the row it
 * cites without downloading the dataset. It is an aid, never a decision: it proves the recorded
 * values equal the row, not that the row belongs to the company it was linked to.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const text = (max: number) => z.string().max(max);
const Row = z.object({
  reference: text(200),
  amendment: text(20).nullable(),
  reportedName: text(400),
  operatingName: text(400).nullable(),
  businessNumber: text(40).nullable(),
  postalArea: text(10).nullable(),
  department: text(400),
  program: text(400).nullable(),
  value: text(40).nullable(),
  start: text(20).nullable(),
  end: text(20).nullable(),
});
export type GovCheckRow = z.infer<typeof Row>;

const GovCheck = z.object({
  format: z.literal("candef-gov-row-check"),
  version: z.literal(1),
  dataset: text(40),
  datasetChecksums: z.array(text(200)).max(8),
  checkedAt: text(40),
  results: z.record(
    text(200),
    z.object({
      verdict: z.enum(["match", "findings"]),
      findings: z.array(text(200)).max(50),
      rows: z.array(Row).max(6),
    }),
  ),
});
export type GovCheckFile = z.infer<typeof GovCheck>;

/** The newest valid result file in `<cacheDir>/review`, or null (the workspace then simply omits it). */
export function readGovCheck(cacheDir: string): GovCheckFile | null {
  const dir = join(cacheDir, "review");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => /^gov-check-.*\.json$/.test(f));
  for (const file of files.sort().reverse()) {
    try {
      return GovCheck.parse(JSON.parse(readFileSync(join(dir, file), "utf8")));
    } catch {
      // Unreadable or invalid: try the next older file.
    }
  }
  return null;
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

const COLUMNS = [
  "Reference",
  "Recipient as reported",
  "BN",
  "Postal area",
  "Department",
  "Value",
  "Dates",
];
function rowHtml(row: GovCheckRow): string {
  const { amendment, operatingName, end } = row;
  const cells = [
    esc(row.reference) + (amendment === null ? "" : ` / amendment ${esc(amendment)}`),
    esc(row.reportedName) +
      (operatingName ? ` <span class="muted">(operating: ${esc(operatingName)})</span>` : ""),
    esc(row.businessNumber ?? ""),
    esc(row.postalArea ?? ""),
    esc(row.department),
    esc(row.value ?? ""),
    esc(row.start ?? "") + (end ? ` to ${esc(end)}` : ""),
  ];
  return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
}
/** HTML for one agreement: the verdict, the cited row's key fields, and what the check does not show. */
export function govCheckHtml(check: GovCheckFile | null, agreementId: string): string {
  if (!check) return "";
  const dataset = esc(check.dataset);
  const result = check.results[agreementId];
  if (!result)
    return `<div class="rowcheck muted">Row check: this agreement was not in the automated check (dataset ${dataset}).</div>`;
  const verdict =
    result.verdict === "match"
      ? '<span class="ok">Every recorded value equals the cited dataset row.</span>'
      : `<span class="bad">The recorded values differ from the cited row (${result.findings.map(esc).join(", ")}). Do not approve until this is resolved.</span>`;
  const headers = COLUMNS.map((column) => `<th>${column}</th>`).join("");
  const rows = result.rows.length
    ? `<table class="rowtable"><thead><tr>${headers}</tr></thead><tbody>${result.rows.map(rowHtml).join("")}</tbody></table>`
    : '<p class="muted">The cited row could not be shown.</p>';
  return `<div class="rowcheck"><h4>Automated row check <span class="muted">(dataset ${dataset})</span></h4><p>${verdict}</p>${rows}<p class="muted">This confirms the values match the dataset row. It does not decide that the recipient named in the row is the company this claim is attached to: check the name, business number and postal area above against the company.</p></div>`;
}
