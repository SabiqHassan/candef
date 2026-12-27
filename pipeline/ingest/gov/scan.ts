import { readCheckedColumns } from "./csv";
import { foreignCurrency, rowWarnings, type MatchedRow } from "./group";
import { agreementKeys, linkInput, linkRows, recipientOf, type LinkInput } from "./linkage";
import { compare } from "./locators";
import { countMagnitude, matchRecipient, type RecipientIndex } from "./match";
import { recordMatch, type MatchReport } from "./report";
import { isIndividual, referenceColumn, sourceColumns, toRow, validateHeader } from "./tbs";
import type { ContractRow, DatasetKind, GrantRow, Row } from "./tbs";

export interface TbsFile {
  kind: DatasetKind;
  path: string;
}
interface Retained {
  row: Row;
  input: LinkInput;
  counted: boolean;
}
const records = ({ kind, path }: TbsFile) =>
  readCheckedColumns(path, sourceColumns[kind], (headers) => validateHeader(kind, headers));

/** Two streaming passes, retaining only name candidates and collisions on their agreement keys. */
export async function scanTbs(
  files: TbsFile[],
  index: RecipientIndex,
  report: MatchReport,
  magnitude: Map<string, number>,
) {
  const retained: Retained[] = [];
  for (const file of files)
    for await (const raw of records(file)) {
      if (isIndividual(file.kind, raw)) {
        report.rowsRead++;
        report.rowsByDataset.grants++;
        report.skippedIndividualGrants++;
        continue;
      }
      const row = toRow[file.kind](raw);
      const recipient = recipientOf(file.kind, raw);
      const match = matchRecipient(recipient, index);
      if (match.candidates.length)
        retained.push({ row, input: linkInput(file.kind, row), counted: false });
      else
        recordMatch(report, file.kind, raw[referenceColumn[file.kind]]!.trim(), recipient, match);
      report.warnings.push(...rowWarnings(row));
      if ("ref_number" in row) {
        report.foreignCurrencyRows.push(...foreignCurrency(row));
        if (row.agreement_type === "O") report.skippedOtherGrants++;
      }
    }
  // Inspect unknown names sharing selected keys, including earlier rows. They can veto but never acquire a company.
  const keys = new Set(retained.flatMap((r) => r.input.keys));
  if (keys.size)
    for (const file of files)
      for await (const raw of records(file)) {
        if (isIndividual(file.kind, raw)) continue;
        if (!agreementKeys(file.kind, raw).some((key) => keys.has(key))) continue;
        if (matchRecipient(recipientOf(file.kind, raw), index).candidates.length) continue;
        const row = toRow[file.kind](raw);
        retained.push({ row, input: linkInput(file.kind, row), counted: true });
      }
  const decisions = linkRows(
    retained.map((r) => r.input),
    index,
  );
  const byRow = new Map(decisions.map((d) => [d.rowId, d]));
  const contracts: MatchedRow<ContractRow>[] = [];
  const grants: MatchedRow<GrantRow>[] = [];
  for (const { row, input, counted } of retained) {
    const match = byRow.get(input.rowId)!;
    if (!counted) {
      recordMatch(report, input.dataset, input.reference, input.recipient, match);
      countMagnitude(match, magnitude);
    }
    if (match.status !== "confirmed") continue;
    if ("ref_number" in row) grants.push({ row, match });
    else contracts.push({ row, match });
  }
  return {
    contracts,
    grants,
    decisions,
    sourceRows: retained
      .map(({ row, input }) => ({ rowId: input.rowId, cells: row.sourceCells! }))
      .sort((a, b) => compare(a.rowId, b.rowId)),
  };
}
