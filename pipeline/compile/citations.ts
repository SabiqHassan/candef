/**
 * Claim-level citations (P-36, docs/CITATIONS.md).
 *
 * `toCitations` turns a record's evidence into snapshot citations (source + exact locator + how the
 * locator was obtained). `auditCitations` is the compile-time gate: it walks every published claim
 * container in a built snapshot and reports any that lacks a usable citation.
 *
 * The gate checks what a machine can check: a claim has at least one citation, each citation points
 * at a registered source with a URL, title and publisher, the locator is specific (not blank or
 * generic), and a locator that is only a related link never stands alone. It cannot check that the
 * source's text really supports the claim; that is the owner's review, helped by the exact locator.
 */
import { dedupe } from "../../src/domain/claims";
import type { Evidence } from "../../src/domain/schema/corpus";
import type { Citation, Snapshot } from "../../src/domain/schema/snapshot";

export function toCitations(evidence: Evidence[]): Citation[] {
  return dedupe(
    evidence.map(({ sourceId, locator, locatorQuality: quality }) => ({
      sourceId,
      locator,
      quality,
    })),
  );
}

/** Locators that name nothing. A locator must say where in the source the claim is. */
const GENERIC_LOCATOR =
  /^(n\/?a|none|unknown|tbd|todo|page|the page|website|web ?site|site|source|link|url|document|record|text|body|-+|\.+)$/i;

export function isSpecificLocator(locator: string): boolean {
  const t = locator.trim();
  return t.length >= 2 && !GENERIC_LOCATOR.test(t);
}

/** Every published claim container must carry usable citations. Returns one failure per problem. */
export function auditCitations(
  snap: Pick<Snapshot, "assertions" | "rounds" | "agreements" | "acquisitions" | "sources">,
): { claim: string; problem: string }[] {
  const failures: { claim: string; problem: string }[] = [];
  const check = (claim: string, citations: Citation[]) => {
    const fail = (problem: string) => failures.push({ claim, problem });
    if (citations.length === 0) {
      fail("no citation");
      return;
    }
    for (const { sourceId, locator } of citations) {
      const s = snap.sources[sourceId];
      if (!s) fail(`cites unknown source ${sourceId}`);
      if (s && !s.url.trim()) fail(`source ${sourceId} has no URL`);
      if (s && (!s.title.trim() || !s.publisher.trim()))
        fail(`source ${sourceId} lacks a title or publisher`);
      if (!isSpecificLocator(locator))
        fail(`locator "${locator}" does not say where in ${sourceId} the claim is`);
    }
    if (citations.every((c) => c.quality === "related_link"))
      fail("only related-link evidence (never sufficient alone)");
  };

  // Superseded values are history, shown with their own evidence; they still need citations.
  for (const a of Object.values(snap.assertions))
    check(`assertion ${a.id} (${a.label})`, a.evidence);
  for (const r of snap.rounds) {
    if (r.verification !== "verified") continue;
    check(`round ${r.id}`, r.citations);
    for (const d of r.disclosures) check(`round ${r.id} disclosure ${d.id}`, d.citations);
    for (const p of r.participants)
      check(`round ${r.id} participant ${p.reportedName}`, p.citations);
  }
  for (const g of snap.agreements) {
    check(`agreement ${g.id}`, g.citations);
    for (const v of g.valueStatements) check(`agreement ${g.id} value statement`, v.citations);
    for (const row of g.rows)
      if (row.citation) check(`agreement ${g.id} row ${row.reportingPeriod}`, [row.citation]);
  }
  for (const q of snap.acquisitions) check(`acquisition ${q.id}`, q.citations);
  return failures;
}
