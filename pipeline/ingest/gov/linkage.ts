import { append } from "../../../src/domain/collections";
import { businessNumberRoot, nameKeys, postalFsa } from "../../research/names";
import { compare, rowFingerprint, rowLocator } from "./locators";
import { matchRecipient, type MatchResult, type Recipient, type RecipientIndex } from "./match";
import { recipientNames, referenceColumn, type Cells, type DatasetKind, type TbsRows } from "./tbs";
import { unique } from "./util";

export interface LinkInput {
  rowId: string;
  dataset: DatasetKind;
  reference: string;
  locator: string;
  recipient: Recipient;
  /** Typed, department-scoped agreement keys; never a name, BN or contract batch. */
  keys: string[];
}
export interface LinkDecision extends MatchResult {
  rowId: string;
  dataset: DatasetKind;
  locator: string;
  outcome: "linked" | "candidate" | "excluded";
  reasons: string[];
  anchors: string[];
}

export function recipientOf(kind: DatasetKind, cells: Partial<Cells>): Recipient {
  const names = recipientNames(kind, cells);
  return kind === "contracts"
    ? { names, businessNumber: null, postal: cells.vendor_postal_code ?? null }
    : {
        names: names.filter(Boolean),
        businessNumber: cells.recipient_business_number ?? null,
        postal: cells.recipient_postal_code ?? null,
      };
}
export function agreementKeys(kind: DatasetKind, cells: Partial<Cells>): string[] {
  const text = (column: string) => (cells[column] ?? "").trim();
  const contract = kind === "contracts";
  const department = text("owner_org") || (contract ? text("buyer_name") : "");
  const identifiers = contract
    ? [["contracts", text("procurement_id")]]
    : [
        ["grants-ref", text("ref_number")],
        ["grants-number", text("agreement_number")],
      ];
  return identifiers
    .filter(([, identifier]) => department && identifier)
    .map(([type, identifier]) => JSON.stringify([type, department, identifier]));
}
export function linkInput<K extends DatasetKind>(kind: K, row: TbsRows[K]): LinkInput {
  const cells = row as unknown as Cells;
  const { names, businessNumber, postal } = recipientOf(kind, cells);
  return {
    rowId: `${kind}:${rowFingerprint(row)}`,
    dataset: kind,
    reference: cells[referenceColumn[kind]]!,
    locator: rowLocator(kind, row),
    recipient: { names, businessNumber: businessNumber || null, postal: postal || null },
    keys: agreementKeys(kind, cells),
  };
}

const outcomes = {
  confirmed: "linked",
  ambiguous: "candidate",
  no_match: "excluded",
  consortium: "excluded",
} as const;
/** Two finite propagation stages. Only independent direct seeds teach identifiers; no recursive name learning. */
export function linkRows(inputs: readonly LinkInput[], index: RecipientIndex): LinkDecision[] {
  const rows = inputs
    .map((input) => ({
      ...input,
      names: input.recipient.names.flatMap(nameKeys),
      bn: businessNumberRoot(input.recipient.businessNumber),
      fsa: postalFsa(input.recipient.postal),
    }))
    .sort((a, b) => compare(a.rowId, b.rowId));
  const decisions = rows.map((r): LinkDecision => {
    const match = matchRecipient(r.recipient, index);
    return {
      ...match,
      rowId: r.rowId,
      dataset: r.dataset,
      locator: r.locator,
      outcome: outcomes[match.status],
      reasons: [match.method],
      anchors: [],
    };
  });
  const decide = (
    d: LinkDecision,
    status: "confirmed" | "ambiguous",
    method: string,
    anchors: string[],
  ) => Object.assign(d, { status, outcome: outcomes[status], method, anchors });

  const byKey = new Map<string, number[]>();
  rows.forEach((r, i) => r.keys.forEach((key) => append(byKey, key, i)));
  const groups = [...byKey].sort(([a], [b]) => compare(a, b));
  // A contradictory/unresolved party poisons the key, including already confirmed rows.
  const contradictory = (members: number[]) =>
    new Set(members.flatMap((i) => decisions[i]!.candidates)).size > 1 ||
    new Set(members.flatMap((i) => rows[i]!.bn ?? [])).size > 1 ||
    members.some((i) => {
      const { status, method } = decisions[i]!;
      return status !== "confirmed" && method !== "name_only";
    });
  const blocked = new Set(groups.flatMap(([, members]) => (contradictory(members) ? members : [])));
  // Do not let a blocked bridge contaminate a neighboring key.
  for (let size = -1; size !== blocked.size;) {
    size = blocked.size;
    for (const [, members] of groups)
      if (members.some((i) => blocked.has(i))) members.forEach((i) => blocked.add(i));
  }
  for (const i of blocked) {
    const d = decisions[i]!;
    if (!d.candidates.length) continue;
    decide(d, "ambiguous", "agreement_identity_conflict", []);
    d.reasons = unique([...d.reasons, d.method]).sort(compare);
  }

  const seeds = decisions.flatMap((d, i) => (d.status === "confirmed" ? [i] : []));
  decisions.forEach((d, i) => {
    if (blocked.has(i) || d.method !== "name_only") return;
    const { names, bn, fsa } = rows[i]!;
    const anchors = seeds.filter((j) => {
      const anchor = rows[j]!;
      const seed = decisions[j]!;
      return (
        seed.orgId === d.orgId &&
        ((bn !== null && bn === anchor.bn) ||
          (seed.method === "name+bn" && fsa !== null && fsa === anchor.fsa)) &&
        anchor.names.some((name) => names.includes(name))
      );
    });
    if (!anchors.length) return;
    decide(
      d,
      "confirmed",
      bn ? "anchor+bn" : "anchor+postal",
      anchors.map((j) => rows[j]!.rowId),
    );
    d.reasons.push(d.method);
  });
  // Group-based propagation can cross periods/references, but not a conflicting party or dataset family.
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, members] of groups) {
      if (members.some((i) => blocked.has(i))) continue;
      const anchors = members.flatMap((i) => {
        const d = decisions[i]!;
        if (d.status !== "confirmed") return [];
        return d.anchors.length ? d.anchors : [d.rowId];
      });
      if (!anchors.length) continue;
      for (const i of members) {
        const d = decisions[i]!;
        if (d.method !== "name_only") continue;
        decide(d, "confirmed", "agreement_anchor", unique(anchors).sort(compare));
        d.reasons.push(`same scoped identifier ${key}`);
        changed = true;
      }
    }
  }
  return decisions;
}
