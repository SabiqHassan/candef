/**
 * Records that rest on a row of the federal contracts or grants dataset: the row is the original, so
 * every recorded value must equal it. No AI and no network; the rows come from the registered copies.
 */
import type { Agreement, Corpus, Evidence } from "../../../src/domain/schema/corpus";
import type { MigrationPlan } from "../../ingest/gov/migration";
import { readColumns } from "../../ingest/gov/csv";
import { locatorMatches, parseLocator } from "../../ingest/gov/locators";
import type { DatasetKind, Row } from "../../ingest/gov/tbs";
import { unique } from "../../ingest/gov/util";
import { nameKey } from "../names";
import { collectCitedRefs, loadRawRows, verifyAgreement, type RawRows } from "../verifyGovClaims";
import { anchorRows, isContract, legalFormClass, recipientOf } from "./company";
import { evidenceOf, type ResearchRecord, type RowFacts } from "./values";

/** The registered TBS dataset sources (research/sources). */
export const DATASET_SOURCES = { contracts: "src_54baa50305c0", grants: "src_06a51c1749c5" };
/** The federal corporations file (active corporations), also cited row by row. */
export const CORPORATIONS_SOURCE = "src_172c3a6916b7";

/** The federal rows the records cite, by reference number and by corporation number. */
export type FederalRows = RawRows & { corporations?: Map<string, RowFacts> };

// ---- Rows cited by any record ---------------------------------------------------------------

/** A dataset locator may end with a hint naming the fields used: "(field_name)", "(Number (BN))". */
const FIELD_HINT = /\s*\((?:[^()]|\([^()]*\))*\)\s*$/;
const locatorFields = (locator: string) => parseLocator(locator.replace(FIELD_HINT, "").trim());

/** The references these records cite, for `loadFederalRows`. */
export function citedRefs(records: ResearchRecord[]) {
  const refs = {
    ...collectCitedRefs(records.filter((r): r is Agreement => "parties" in r)),
    corporations: new Set<string>(),
  };
  const cited = [
    [DATASET_SOURCES.contracts, "reference_number", refs.contracts],
    [DATASET_SOURCES.grants, "ref_number", refs.grants],
    [CORPORATIONS_SOURCE, "corporation_number", refs.corporations],
  ] as const;
  for (const { sourceId, locator } of records.flatMap(evidenceOf))
    for (const [source, field, found] of cited) {
      const reference = sourceId === source && locatorFields(locator)?.get(field);
      if (reference) found.add(reference);
    }
  return refs;
}

/** Reads the cited rows; each file is scanned once, and only when a record cites it. */
export async function loadFederalRows(
  files: { contracts: string | null; grants: string | null; corporations: string | null },
  refs: ReturnType<typeof citedRefs>,
): Promise<FederalRows | null> {
  const { contracts, grants } = files;
  let rows: FederalRows = { contracts: new Map(), grants: new Map() };
  if (refs.contracts.size || refs.grants.size) {
    if (!contracts || !grants) return null;
    rows = await loadRawRows(contracts, grants, refs, {
      grants: ["recipient_city", "recipient_province"],
    });
  }
  rows.corporations = new Map();
  if (refs.corporations.size && files.corporations) {
    const columns = {
      number: "Corporation number",
      bn: "Business number (BN)",
      name: "Corporate name - form 1",
      otherName: "Corporate name - form 2",
      city: "City/town",
      province: "Province/territory",
      postalCode: "Postal code",
    };
    for await (const cells of readColumns(files.corporations, Object.values(columns))) {
      const cell = (column: keyof typeof columns) => cells[columns[column]]?.trim() || null;
      const corporationNumber = cell("number");
      if (corporationNumber && refs.corporations.has(corporationNumber))
        rows.corporations.set(corporationNumber, {
          names: [cell("name"), cell("otherName")].filter((n) => n !== null),
          businessNumber: cell("bn"),
          corporationNumber,
          cities: [cell("city")].filter((c) => c !== null),
          province: cell("province"),
          postalCode: cell("postalCode"),
        });
    }
  }
  return rows;
}

function rowFacts(row: Row): RowFacts {
  const { recipient_city, recipient_province } = row as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);
  const [name, number, postalCode] = isContract(row)
    ? [row.vendor_name, null, row.vendor_postal_code]
    : [row.recipient_legal_name, row.recipient_business_number, row.recipient_postal_code];
  const sides = (x: unknown) => (text(x) ?? "").split("|").flatMap((side) => text(side) ?? []);
  return {
    names: sides(name),
    businessNumber: text(number),
    corporationNumber: null,
    cities: sides(recipient_city),
    province: text(recipient_province),
    postalCode: text(postalCode),
  };
}

/** What the dataset rows an evidence item cites say (empty when it cites none). */
export function citedRows(e: Evidence, rows: FederalRows | null): RowFacts[] {
  const fields = locatorFields(e.locator);
  if (!rows || !fields) return [];
  switch (e.sourceId) {
    case DATASET_SOURCES.contracts: {
      // A reference number is reused by many departments: every other field in the locator
      // (procurement ID, owner organization, vendor) narrows it to the cited row.
      const pool = rows.contracts.get(fields.get("reference_number") ?? "") ?? [];
      return pool.filter((r) => locatorMatches(fields, r)).map(rowFacts);
    }
    case DATASET_SOURCES.grants: {
      const amendment = fields.get("amendment_number");
      const pool = rows.grants.get(fields.get("ref_number") ?? "") ?? [];
      return pool
        .filter((r) => amendment === undefined || String(r.amendment_number) === amendment)
        .map(rowFacts);
    }
    case CORPORATIONS_SOURCE:
      return [rows.corporations?.get(fields.get("corporation_number") ?? "")].flatMap(
        (r) => r ?? [],
      );
    default:
      return [];
  }
}

/**
 * Rows cited by any evidence of a record whose recipient has this entity's base name but a
 * different legal element than every recorded legal name.
 */
export function legalFormRisks(
  evidence: Evidence[],
  rows: FederalRows | null,
  names: string[],
): { rowName: string; entityName: string; reference: string }[] {
  const legal = names.filter(legalFormClass);
  return evidence.flatMap((e) =>
    citedRows(e, rows)
      .flatMap((row) => row.names)
      .flatMap((rowName) => {
        const form = legalFormClass(rowName);
        const sameBase = legal.filter((n) => nameKey(n) === nameKey(rowName));
        if (!form || !sameBase.length || sameBase.some((n) => legalFormClass(n) === form))
          return [];
        return [
          { rowName, entityName: sameBase[0]!, reference: e.locator.replace(FIELD_HINT, "") },
        ];
      }),
  );
}

// ---- Government agreements ------------------------------------------------------------------

const DATASETS = {
  contracts: {
    reference: "reference_number",
    roles: ["buyer", "prime"],
    families: ["procurement"],
  },
  grants: {
    reference: "ref_number",
    roles: ["funder", "recipient"],
    families: ["grant_contribution", "other_transfer"],
  },
};

/** What the reconciliation plan still has to do to an agreement, if anything. */
function planProblems(id: string, plan: MigrationPlan): string[] {
  const change = plan.changes.find((c) => c.oldIds.includes(id));
  if (!change) return [];
  const { action, fields, blocked } = change;
  const problems: string[] = [];
  // A candidate or missing component is never applied; it needs the owner, not another apply.
  if (action === "candidate")
    problems.push(
      "reconciliation candidate: the migration never applies it; the record has to be reconciled by hand (GOV_LINKAGE.md runbook step 3)",
    );
  else if (action === "missing")
    problems.push(
      "missing from the current import: no dataset row links to this record any more (kept, not deleted)",
    );
  else if (action !== "unchanged")
    problems.push(
      `pending migration ${action}${fields.length ? ` (${fields.slice(0, 6).join(", ")})` : ""}: apply the reviewed migration first`,
    );
  if (blocked) problems.push("migration component is blocked");
  return problems;
}

/**
 * One federal agreement against its rows. Empty lists mean it passes; `pending` names the proposed
 * identity anchors and names the owner has to approve with it.
 */
export function checkAgreement(
  g: Agreement,
  kind: DatasetKind,
  inputs: {
    corpus: Corpus;
    rows: RawRows;
    datasetSources: Record<DatasetKind, string>;
    plan: MigrationPlan | null;
    /** The duplicate-number case this agreement is in, if any. */
    duplicate: string | undefined;
  },
) {
  const { corpus, rows, datasetSources, plan, duplicate } = inputs;
  const { reference, roles, families } = DATASETS[kind];

  // Values and parties equal the rows.
  const fields = verifyAgreement(g, rows, { strictLocators: true, datasetSources }).map(
    (f) => f.field,
  );
  const [misnamed, differing] = [true, false].map((name) =>
    fields.filter((f) => f.endsWith(".reportedName") === name),
  ) as [string[], string[]];
  const value = roles
    .filter((role) => g.parties.filter((p) => p.role === role).length !== 1)
    .map((role) => `needs exactly one ${role}`);
  if (!families.includes(g.family))
    value.push(`family ${g.family} does not fit the ${kind} dataset`);
  if (misnamed.length) value.push(`party name differs from the row: ${misnamed.join(", ")}`);
  if (differing.length) {
    const names = unique(differing.map((f) => f.replace(/\[\d+\]/g, "[]"))).slice(0, 8);
    value.push(`${differing.length} difference(s) from the dataset rows: ${names.join(", ")}`);
  }

  // The rows are this company's.
  const cited = g.evidence.flatMap((e) => {
    const located = parseLocator(e.locator);
    const pool: Row[] = rows[kind].get(located?.get(reference) ?? "") ?? [];
    return located ? pool.filter((r) => locatorMatches(located, r)) : [];
  });
  const party = g.parties.find((p) => p.role === "prime" || p.role === "recipient");
  const anchored = anchorRows(party ? cited.map(recipientOf) : [], party?.orgId ?? "", corpus);
  if (!party) anchored.problems.push("no prime or recipient party");
  else if (!cited.length) anchored.problems.push("no cited row to anchor");

  // Nothing about it is waiting to be reconciled.
  const conflict = duplicate ? [`duplicate-number case: ${duplicate}`] : [];
  const references = new Set(
    g.evidence.map((e) => parseLocator(e.locator)?.get("ref_number")).filter(Boolean),
  );
  if (kind === "grants" && references.size > 1)
    conflict.push(`hand-merged record (${references.size} references)`);
  conflict.push(
    ...(plan
      ? planProblems(g.id, plan)
      : ["no reconciliation plan supplied (run the GOV_LINKAGE runbook plan step)"]),
  );
  return { value, company: anchored, conflict };
}
