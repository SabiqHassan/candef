import { z } from "zod";
import { append } from "../../../src/domain/collections";
import type { Agreement } from "../../../src/domain/schema/corpus";
import { byId, compare, digest, parseLocator } from "./locators";
import { unique } from "./util";

export const AgreementIdentity = z.object({
  id: z.string(),
  legacyIds: z.array(z.string()),
  rowIds: z.array(z.string()),
  key: z.string(),
  reason: z.string(),
});
export type AgreementIdentity = z.infer<typeof AgreementIdentity>;
export function partyScope(a: Agreement): string {
  return JSON.stringify([
    a.family,
    a.parties
      .filter((p) => ["buyer", "funder", "prime", "recipient"].includes(p.role))
      .map((p) => `${p.role}:${p.orgId}`)
      .sort(compare),
  ]);
}
export function externalValues(a: Agreement, system: string): string[] {
  const values = a.externalIds.filter((x) => x.system === system).map((x) => x.value.trim());
  return unique(values.filter(Boolean)).sort(compare);
}
export const numberSystem = (a: Agreement): string =>
  a.family === "grant_contribution"
    ? "tbs-grants:agreement_number"
    : "tbs-contracts:procurement_id";
/** Only IDs which identify an agreement within its party scope. Batches and solicitations excluded. */
export function identityTokens(a: Agreement): string[] {
  const scope = partyScope(a);
  const tokens = (system: string, values = externalValues(a, system)) =>
    values.map((value) => `${scope}:${system}:${value}`);
  const cited =
    a.family === "grant_contribution"
      ? a.evidence.map((e) => parseLocator(e.locator)?.get("ref_number") ?? "").filter(Boolean)
      : [];
  return unique([
    ...(a.family === "procurement"
      ? [...tokens("tbs-contracts:procurement_id"), ...tokens("canadabuys:contractNumber")]
      : tokens("tbs-grants:ref_number")),
    ...tokens("tbs-grants:ref_number", cited),
  ]).sort(compare);
}

const caseReasons = {
  revised_total_candidate:
    "Same scoped number, program and start date; a revised total is plausible but not proven; do not sum",
  separate_component_candidate:
    "Same scoped number, differing programs; separate components or a renamed program remain possible; do not sum",
  unknown:
    "Shared scoped identifier without enough evidence to distinguish duplicate from separate agreement; do not sum",
};
function classify(group: Agreement[]): keyof typeof caseReasons {
  if (group.some((a) => a.family !== "grant_contribution")) return "unknown";
  const programs = group.map((a) => JSON.stringify(externalValues(a, "tbs-grants:program")));
  if (new Set(programs).size > 1) return "separate_component_candidate";
  const start = group[0]!.startOn;
  return start !== null && group.every((a) => a.startOn === start)
    ? "revised_total_candidate"
    : "unknown";
}
export function reconcileNumbers(agreements: Agreement[]) {
  const groups = new Map<string, Agreement[]>();
  for (const a of agreements) {
    const values = externalValues(a, numberSystem(a));
    if (a.family !== "grant_contribution")
      values.push(...externalValues(a, "canadabuys:contractNumber"));
    for (const value of values) append(groups, JSON.stringify([partyScope(a), value]), a);
  }
  const cases = [...groups].flatMap(([key, entries]) => {
    const group = [...new Map(entries.map((a) => [a.id, a])).values()];
    if (group.length < 2) return [];
    const classification = classify(group);
    const ids = group.map((a) => a.id).sort(compare);
    return [{ key: digest(key), ids, classification, reason: caseReasons[classification] }];
  });
  const held = new Set(cases.flatMap((c) => c.ids));
  return {
    agreements: agreements.filter((a) => !held.has(a.id)).sort(byId),
    cases: cases.sort((a, b) => compare(a.key, b.key)),
  };
}
