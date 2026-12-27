/**
 * Agreement resolution (DATA_SCHEMA §9 + v0.3 delta, P-16, P-19).
 *
 * - Disclosure rows are cumulative; the latest row is the current total (it may be lower than
 *   the original: negative amendments are real).
 * - A consortium total is never attributed to a member unless an allocation is disclosed.
 * - Procurement and grants stay separate families; a grant never implies a customer.
 * - "Other transfer payments" are a third family: never counted as grants or as procurement, and
 *   their value is the agreement amount the source states, not a confirmed disbursement.
 */
import { pick } from "../../src/domain/collections";
import type { Agreement, Money } from "../../src/domain/schema/corpus";
import type { AgreementView, AttributionView } from "../../src/domain/schema/snapshot";
import { toCitations } from "./citations";
import { hasValidReview } from "./hash";

const COMPANY_ROLES = new Set(["prime", "member", "recipient", "subcontractor", "partner"]);

export function currentValue(g: Agreement): { money: Money | null; basis: string } {
  const amount = g.disclosureRows.at(-1)?.totalValue;
  if (amount !== undefined) {
    const { currency } = g;
    return {
      // A row without a stated total is a gap in the disclosure, never a zero.
      money:
        amount === null
          ? {
              amount,
              currency,
              disclosure: "undisclosed",
              asStated: "total not stated in the disclosure",
            }
          : { amount, currency, disclosure: "disclosed", asStated: `${currency} ${amount}` },
      basis: g.disclosureRows.length > 1 ? "amended_total" : "award_value",
    };
  }
  const awarded =
    g.valueStatements.find((v) => v.basis.stage === "awarded") ?? g.valueStatements[0];
  return { money: awarded?.money ?? null, basis: awarded?.basis.stage ?? "unknown" };
}

export function attributions(g: Agreement, companyIds: ReadonlySet<string>): AttributionView[] {
  const members = g.parties.filter(
    (p) =>
      COMPANY_ROLES.has(p.role) &&
      p.evidenceStrength === "party_of_record" &&
      companyIds.has(p.orgId),
  );
  const value = currentValue(g).money;
  return members.map(({ orgId }) => {
    if (value?.disclosure === "not_applicable")
      return { orgId, money: null, basis: "not_applicable" };
    const allocation = g.allocations.find((a) => a.orgId === orgId);
    if (allocation) return { orgId, money: allocation.money, basis: "allocation" };
    if (members.length === 1) return { orgId, money: value, basis: "sole_party" };
    return { orgId, money: null, basis: "consortium_undisclosed" };
  });
}

const cad = (m: Money | null) =>
  m?.currency === "CAD" && m.amount !== null ? Number(m.amount) : null;

/** The published view, or null unless the agreement is verified and involves a published company. */
export function buildAgreementView(
  g: Agreement,
  companyIds: ReadonlySet<string>,
  programName: string | null,
): AgreementView | null {
  if (!hasValidReview("agreement", g)) return null;
  const attributed = attributions(g, companyIds);
  if (!attributed.length) return null;
  const { money, basis } = currentValue(g);
  const counterparty =
    g.parties.find((p) => p.role === "buyer" || p.role === "funder") ??
    g.parties.find((p) => p.role === "partner" && !companyIds.has(p.orgId));
  // One evidence entry per disclosure row is the importer's layout: row i is read from evidence i.
  // Records that keep a different layout get a record-level citation list only.
  const citedByRow = g.evidence.length === g.disclosureRows.length;
  return {
    ...pick(g, "id", "family", "type"),
    sourceClassification: g.sourceClassification ?? null,
    title: g.title,
    programName,
    counterpartyId: counterparty?.orgId ?? null,
    parties: g.parties,
    currentValue: money,
    currency: g.currency,
    originalValue: g.disclosureRows[0]?.originalValue ?? null,
    valueBasis: basis,
    valueStatements: g.valueStatements.map((v) => ({
      money: v.money,
      basis: `${v.basis.stage}; options ${v.basis.options}; taxes ${v.basis.taxes}`,
      sourceIds: v.evidence.map((e) => e.sourceId),
      citations: toCitations(v.evidence),
    })),
    rows: g.disclosureRows.map((r, i) => ({
      ...pick(r, "reportingPeriod", "instrument", "amendmentValue", "totalValue", "endOnAsStated"),
      citation: citedByRow ? toCitations([g.evidence[i]!])[0]! : null,
    })),
    attributions: attributed,
    ...pick(g, "announcedOn", "startOn"),
    status: g.statusAsOf,
    ...pick(g, "repayability", "externalIds"),
    verification: "verified",
    epistemic: g.epistemic,
    sourceIds: [...new Set(g.evidence.map((e) => e.sourceId))],
    citations: toCitations(g.evidence),
    // For the drawing threshold only: the attributable value, else the agreement total (consortium).
    thresholdValueCad:
      g.family === "procurement"
        ? Math.max(0, ...attributed.map((a) => cad(a.money) ?? cad(money) ?? 0))
        : null,
  };
}
