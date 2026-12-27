/**
 * The claims shown for a company, each with its citations (P-36, docs/CITATIONS.md).
 *
 * A pure view over the snapshot: it invents nothing. It is used where a dense view (a list row, the
 * dossier's source table) needs one place that answers "what is claimed here and what supports it".
 */
import type { SnapshotIndex } from "./index";
import { formatMoney, formatPartialDate, formatTotals } from "./format";
import type { Citation, OrgView } from "./schema/snapshot";

/** How a claim relates to its evidence (see docs/CITATIONS.md). */
export type ClaimBasis = "sourced" | "interpretation" | "derived";

export interface ClaimRef {
  id: string;
  group: "Identity" | "Ownership" | "Financing" | "Government";
  label: string;
  value: string;
  basis: ClaimBasis;
  citations: Citation[];
  /** The records behind the claim (for their verification basis); empty for derived claims. */
  recordIds: string[];
}

/** Without exact repeats of a source and locator; the first and the order are kept. */
export function dedupe(citations: Citation[]): Citation[] {
  const unique = new Map<string, Citation>();
  for (const c of citations) {
    const key = `${c.sourceId}\u0000${c.locator}`;
    if (!unique.has(key)) unique.set(key, c);
  }
  return [...unique.values()];
}

const basisOf = (records: { epistemic: string }[]): ClaimBasis =>
  records.some((r) => r.epistemic === "analyst_interpretation") ? "interpretation" : "sourced";

/** Citations behind a set of assertions, and whether any of them is an analyst interpretation. */
export function assertionCitations(
  ix: SnapshotIndex,
  assertionIds: string[],
): { citations: Citation[]; basis: ClaimBasis } {
  const list = assertionIds.map((id) => ix.snap.assertions[id]).filter((a) => !!a);
  return { citations: dedupe(list.flatMap((a) => a.evidence)), basis: basisOf(list) };
}

const verifiedRounds = (ix: SnapshotIndex, org: OrgView) =>
  (ix.roundsByCompany.get(org.id) ?? []).filter((r) => r.verification === "verified");

export function companyClaims(ix: SnapshotIndex, org: OrgView): ClaimRef[] {
  const claims: ClaimRef[] = [];
  const fact = (
    id: string,
    group: ClaimRef["group"],
    label: string,
    value: string | null | undefined,
    recordIds: string[],
  ) => {
    const { citations, basis } = assertionCitations(ix, recordIds);
    if (value != null && citations.length)
      claims.push({ id, group, label, value, basis, citations, recordIds });
  };
  const nameOf = (orgId: string, fallback: string) => ix.org.get(orgId)?.name ?? fallback;

  const { legalName, hq, founded, segment, listing, eligibility, ownership } = org;
  fact("legalName", "Identity", "Legal name", legalName.value, legalName.assertionIds);
  const place = hq.value && [hq.value.city, hq.value.province, hq.value.country];
  fact("hq", "Identity", "Headquarters", place?.filter(Boolean).join(", "), hq.assertionIds);
  fact("founded", "Identity", "Founded", founded.value?.toString(), founded.assertionIds);
  const sector = segment.value && `${segment.value.sectorLabel}: ${segment.value.label}`;
  fact("segment", "Identity", "Classification", sector, segment.assertionIds);
  const ticker = listing.value && `${listing.value.exchange}: ${listing.value.ticker}`;
  fact("listing", "Identity", "Listing", ticker, listing.assertionIds);
  if (eligibility) {
    const { decision, assertionIds } = eligibility;
    const value = decision === "included" ? "Included" : decision;
    fact("eligibility", "Identity", "Eligibility", value, assertionIds);
  }
  if (ownership.parentId) {
    const parent = nameOf(ownership.parentId, "Parent organization");
    fact("ownership", "Ownership", "Parent company", parent, ownership.assertionIds);
  }
  for (const { orgId, event, date, direction, assertionIds } of org.lineage ?? [])
    fact(
      `lineage:${assertionIds.join(":")}`,
      "Ownership",
      direction === "predecessor_of" ? "Predecessor of" : "Successor of",
      `${nameOf(orgId, "Company")} (${event.replaceAll("_", " ")}, ${formatPartialDate(date)})`,
      assertionIds,
    );

  const rounds = verifiedRounds(ix, org);
  for (const r of rounds) {
    const label = `${r.label ?? "Round"}, ${formatPartialDate(r.date)}`;
    if (r.citations.length)
      claims.push({
        id: `${r.id}:round`,
        group: "Financing",
        label,
        value: r.resolved.money ? formatMoney(r.resolved.money) : "Amount not stated",
        basis: basisOf([r]),
        citations: dedupe([r, ...r.disclosures].flatMap((x) => x.citations)),
        recordIds: [r.id],
      });
    const investors = r.participants.flatMap((p) => p.citations);
    if (investors.length)
      claims.push({
        id: `${r.id}:investors`,
        group: "Financing",
        label: `${label}: investors`,
        value: r.participants.map((p) => nameOf(p.investorId, p.reportedName)).join(", "),
        basis: "sourced",
        citations: dedupe(investors),
        recordIds: [r.id],
      });
  }
  if (rounds.length && org.financing?.totals.length)
    claims.push({
      id: "financing-total",
      group: "Financing",
      label: "Disclosed capital (sum across rounds)",
      value: formatTotals(org.financing.totals),
      basis: "derived",
      citations: financingCitations(ix, org).total,
      recordIds: [],
    });

  for (const g of ix.agreementsByOrg.get(org.id) ?? []) {
    claims.push({
      id: g.id,
      group: "Government",
      label: g.title,
      value: g.currentValue ? formatMoney(g.currentValue) : "Value not stated",
      basis: basisOf([g]),
      citations: g.citations,
      recordIds: [g.id],
    });
    const counterparty = g.counterpartyId ? ix.org.get(g.counterpartyId) : undefined;
    if (counterparty?.kind === "government_body" && counterparty.hq.state === "verified")
      fact(
        `${g.id}:jurisdiction`,
        "Government",
        "Government counterparty country",
        counterparty.hq.value?.country,
        counterparty.hq.assertionIds,
      );
  }
  for (const q of ix.snap.acquisitions) {
    if (q.targetId !== org.id && q.acquirerId !== org.id) continue;
    const isTarget = q.targetId === org.id;
    const other = nameOf(isTarget ? q.acquirerId : q.targetId, "Organization");
    claims.push({
      id: q.id,
      group: "Ownership",
      label: isTarget ? "Acquired by" : "Acquired",
      value: `${other}, completed ${formatPartialDate(q.completedOn)}`,
      basis: "sourced",
      citations: q.citations,
      recordIds: [q.id],
    });
  }
  return claims;
}

/** Citations behind the dense summaries (list rows, card metrics): the total and the latest round. */
export function financingCitations(
  ix: SnapshotIndex,
  org: OrgView,
): { total: Citation[]; latest: Citation[] } {
  // Newest first, undated last (`indexSnapshot`).
  const rounds = verifiedRounds(ix, org);
  return {
    total: dedupe(rounds.flatMap((r) => r.citations)),
    latest: dedupe(rounds[0]?.citations ?? []),
  };
}
