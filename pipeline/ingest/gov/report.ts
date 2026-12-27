import type { foreignCurrency, RowWarning } from "./group";
import { compare, sortCanonical } from "./locators";
import type { MatchResult, MatchStatus, Recipient } from "./match";
import type { DatasetKind } from "./tbs";
import { increment, markdownTable } from "./util";

type ReportDataset = DatasetKind | "canadabuys";
type Counts = Record<string, number>;
const noMatches = (): Record<MatchStatus, number> => ({
  confirmed: 0,
  ambiguous: 0,
  no_match: 0,
  consortium: 0,
});

export const createCanadaBuysReport = () => ({
  rowsRead: 0,
  countsByContractStatus: {} as Counts,
  countsByMatchStatus: noMatches(),
  skippedCancelledGroups: 0,
  currencyCadPerPspcDocumentation: 0,
  taxes: "included",
  amendmentDeltas: "not_derived",
  endUserEntities: {} as Counts,
  restructuring:
    "The 2026 restructuring removed standing-offer call-ups, task authorizations, catalogue purchases and placeholder suppliers, and fixed duplicated amounts. Older files may contain these rows; the operator's source ID identifies the file used.",
});

interface ReportRow extends Recipient {
  dataset: ReportDataset;
  reference: string;
  name: string;
  reason: string;
  candidateOrgIds: string[];
}
export const createReport = (importDate: string) => ({
  importDate,
  rowsRead: 0,
  rowsByDataset: { contracts: 0, grants: 0 } as Record<DatasetKind, number> & {
    canadabuys?: number;
  },
  countsByStatus: noMatches(),
  countsByMethod: {} as Counts,
  confirmedRowsPerOrg: {} as Counts,
  ambiguousRows: [] as ReportRow[],
  ambiguousRowsOmitted: 0,
  consortiumRows: [] as ReportRow[],
  unmappedDepartments: {} as Counts,
  skippedOtherGrants: 0,
  /** Rows whose recipient is an individual or sole proprietorship (recipient_type P); D-17. */
  skippedIndividualGrants: 0,
  foreignCurrencyRows: [] as ReturnType<typeof foreignCurrency>,
  warnings: [] as RowWarning[],
  valueBasis: { options: "unknown", taxes: "unknown" },
  proposedAgreements: 0,
});
export type MatchReport = ReturnType<typeof createReport> & {
  canadaBuys?: ReturnType<typeof createCanadaBuysReport>;
};

export function recordMatch(
  report: MatchReport,
  dataset: ReportDataset,
  reference: string,
  recipient: Recipient,
  match: MatchResult,
): void {
  report.rowsRead++;
  increment(report.rowsByDataset, dataset);
  report.countsByStatus[match.status]++;
  increment(report.countsByMethod, match.method);
  if (match.status === "confirmed") increment(report.confirmedRowsPerOrg, match.orgId!);
  if (match.status !== "ambiguous" && match.status !== "consortium") return;
  report[`${match.status}Rows`].push({
    dataset,
    reference,
    name: recipient.names[0] ?? "",
    ...recipient,
    reason: match.method,
    candidateOrgIds: match.candidates,
  });
}
/** Puts every list in an order that does not depend on the input files, and shortens the longest. */
export function finishReport(report: MatchReport): void {
  report.ambiguousRows = sortCanonical(report.ambiguousRows);
  report.ambiguousRowsOmitted = report.ambiguousRows.splice(200).length;
  report.consortiumRows = sortCanonical(report.consortiumRows);
  report.foreignCurrencyRows = sortCanonical(report.foreignCurrencyRows);
  report.warnings = sortCanonical(report.warnings);
}

const table = (headers: string[], rows: unknown[][]) =>
  rows.length ? markdownTable(headers, rows) + "\n" : "None.\n";
const countTable = (counts: Counts) =>
  table(
    ["Key", "Rows"],
    Object.entries(counts).sort(([a], [b]) => compare(a, b)),
  );
const details = (rows: ReportRow[]) =>
  table(
    ["Dataset", "Reference", "Name(s)", "BN", "Postal", "Reason", "Candidates"],
    rows.map((r) => [
      r.dataset,
      r.reference,
      r.names.join("; "),
      r.businessNumber,
      r.postal,
      r.reason,
      r.candidateOrgIds.join(", "),
    ]),
  );
export function renderReport(report: MatchReport): string {
  const { canadaBuys } = report;
  const sections = [
    canadaBuys ? "# Government import match report" : "# TBS import match report",
    `Import date: ${report.importDate}`,
    `Rows read: ${report.rowsRead}`,
    `Contracts: ${report.rowsByDataset.contracts}; grants: ${report.rowsByDataset.grants}`,
    `Proposed agreements: ${report.proposedAgreements}`,
    `All proposals require human review. ${canadaBuys ? "TBS options" : "Options"} and taxes: unknown. Values are row totals; they are never summed. Foreign currency is reported without conversion.`,
  ];
  if (canadaBuys)
    sections.push(
      "## CanadaBuys",
      `CanadaBuys rows read: ${canadaBuys.rowsRead}`,
      "### Contract status counts",
      countTable(canadaBuys.countsByContractStatus),
      "### Match status counts",
      countTable(canadaBuys.countsByMatchStatus),
      `Cancelled groups skipped: ${canadaBuys.skippedCancelledGroups}`,
      `Rows with currency CAD per PSPC documentation: ${canadaBuys.currencyCadPerPspcDocumentation}`,
      "Taxes are included in contractAmount per the PSPC data dictionary. Amendment deltas are not derived: amendmentValue stays null because amendment contractAmount semantics are undocumented. Original values come only from amendment 000; total values come only from totalContractValue.",
      canadaBuys.restructuring,
      "### End-user entities (report only)",
      countTable(canadaBuys.endUserEntities),
    );
  sections.push(
    "## Counts by status",
    countTable(report.countsByStatus),
    "## Counts by method",
    countTable(report.countsByMethod),
    "## Confirmed rows per organization",
    countTable(report.confirmedRowsPerOrg),
    "## Ambiguous rows (up to 200)",
    `Omitted details: ${report.ambiguousRowsOmitted}`,
    details(report.ambiguousRows),
    "## Consortium rows",
    details(report.consortiumRows),
    "## Unmapped departments (confirmed rows)",
    countTable(report.unmappedDepartments),
    "## Skipped other transfer payments",
    `O (other) rows seen: ${report.skippedOtherGrants} (kept only as earlier history of a later G or C row)`,
    "## Individual recipients (never matched, never listed; D-17)",
    `Rows with recipient_type P skipped: ${report.skippedIndividualGrants}`,
    "## Foreign-currency rows",
    table(
      ["Reference", "Amendment", "Currency", "Foreign value"],
      report.foreignCurrencyRows.map((r) => [r.reference, r.amendmentNumber, r.currency, r.value]),
    ),
    "## Warnings",
    table(
      ["Dataset", "Reference", "Reason"],
      report.warnings.map((r) => [r.dataset, r.reference, r.reason]),
    ),
  );
  return sections.join("\n\n") + "\n";
}
