/**
 * Corpus → Snapshot compiler. Validation, integrity gates, resolution and layout.
 * A gate failure means the snapshot must not be published (`CompileResult.ok === false`).
 */
import { groupBy, latestBy, pick } from "../../src/domain/collections";
import {
  Corpus,
  type Evidence,
  type Organization,
  type PredecessorValue,
  type Predicate,
} from "../../src/domain/schema/corpus";
import {
  SNAPSHOT_SCHEMA_VERSION,
  type AgreementView,
  type Fact,
  type HqValue,
  type OrgView,
  type SegmentRef,
  type Snapshot,
  type Vec3,
} from "../../src/domain/schema/snapshot";
import { buildAgreementView } from "./agreements";
import { auditCitations, toCitations } from "./citations";
import { FactIndex, INACTIVE } from "./facts";
import { buildRoundView, countsTowardTotal, totalsByCurrency } from "./financing";
import { buildGraph } from "./graph";
import { canonicalJson, hasValidReview, sha256, withReviewHashCache } from "./hash";
import {
  entityFailures,
  organizationRefs,
  qualityIssues,
  type GateFailure,
  type QualityIssue,
} from "./quality";
import { verificationView } from "./verification";

interface CompileOptions {
  today: string;
  previousPositions?: Record<string, Vec3>;
  /** "share": omit claims whose supporting sources do not allow sharing (D-21 section 8). */
  audience?: "private" | "share";
  /**
   * Local preview only (docs/OVERNIGHT_2026-10-15.md task 7): per record ID, the label shown instead
   * of a verification basis ("Unverified draft…"). Marks the snapshot as a preview.
   */
  draftLabels?: Record<string, string>;
}

interface CompileResult {
  ok: boolean;
  failures: GateFailure[];
  warnings: string[];
  /** Data-quality checks (never block the build; each needs a human look). */
  quality: QualityIssue[];
  snapshot: Snapshot | null;
}

export const PREDICATE_LABEL: Record<string, string> = {
  legal_name: "Legal name",
  hq_location: "Headquarters",
  founded_year: "Founded",
  description: "Description",
  classified_as: "Classification",
  eligibility: "Eligibility",
  public_listing: "Public listing",
  subsidiary_of: "Parent company",
  predecessor_of: "Corporate predecessor event",
  managed_by: "Managed by",
  registry_id: "Registry identifier",
  total_raised_as_stated: "Total raised (as stated by the company)",
};

const TOPICS = ["identity", "financing", "agreements", "eligibility"] as const;

export function compile(input: unknown, options: CompileOptions): CompileResult {
  const parsed = Corpus.safeParse(input);
  if (parsed.success) return withReviewHashCache(() => compileCorpus(parsed.data, options));
  const message = parsed.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".")}: ${i.message}`)
    .join("; ");
  return {
    ok: false,
    failures: [{ gate: "schema", message, ids: [] }],
    warnings: [],
    quality: [],
    snapshot: null,
  };
}

const recordsOf = (c: Corpus) => [...c.assertions, ...c.rounds, ...c.agreements, ...c.acquisitions];

/** Gates on the corpus itself; the gates on what gets published are in `compileCorpus`. */
function inputFailures(corpus: Corpus): GateFailure[] {
  const orgIds = new Set(corpus.organizations.map((o) => o.id));
  const sources = new Map(corpus.sources.map((s) => [s.id, s]));
  const cited: { id: string; evidence: Evidence[] }[] = [
    ...corpus.assertions,
    ...corpus.rounds.flatMap((r) => [
      r,
      ...r.disclosures,
      ...r.participations.map((p) => ({ ...p, id: `${r.id}:${p.investorId}` })),
    ]),
    ...corpus.agreements.flatMap((g) => [
      g,
      ...[...g.valueStatements, ...g.allocations].map((v) => ({ ...v, id: g.id })),
    ]),
    ...corpus.acquisitions,
  ];
  return [
    {
      gate: "demo-isolation",
      message: "Demo and real records mixed in one corpus",
      ids: corpus.organizations.filter((o) => o.isDemo !== corpus.isDemo).map((o) => o.id),
    },
    {
      gate: "demo-isolation",
      message: "Fixture review stamps in a non-demo corpus",
      ids: recordsOf(corpus)
        .filter((r) => !corpus.isDemo && r.review?.by === "demo-fixture")
        .map((r) => r.id),
    },
    ...entityFailures(corpus),
    {
      gate: "dangling-ids",
      message: "References to unknown organizations",
      ids: organizationRefs(corpus)
        .filter(([, id]) => !orgIds.has(id))
        .map(([record, id]) => `${record}->${id}`),
    },
    {
      gate: "evidence-sources",
      message: "Evidence cites unknown sources",
      ids: recordsOf(corpus).flatMap((r) =>
        r.evidence.filter((e) => !sources.has(e.sourceId)).map((e) => `${r.id}->${e.sourceId}`),
      ),
    },
    {
      gate: "evidence-captures",
      message: "Evidence names a capture that its source does not have",
      ids: cited.flatMap((r) =>
        r.evidence
          .filter(({ sourceId, captureId }) => {
            const source = sources.get(sourceId);
            return captureId && source && !source.captures?.some((c) => c.id === captureId);
          })
          .map((e) => `${r.id}->${e.sourceId}@${e.captureId}`),
      ),
    },
  ].filter((f) => f.ids.length);
}

/** Records that no supporting source allows sharing (D-21 section 8), with their organization. */
function withheldFromShare(corpus: Corpus): Map<string, string | undefined> {
  const shareable = new Set(
    corpus.sources
      // An explicit permission decides; without one, only licensed databases are held back.
      .filter((s) =>
        s.permissions?.shareDerivedData
          ? s.permissions.shareDerivedData === "allowed"
          : s.kind !== "licensed_database",
      )
      .map((s) => s.id),
  );
  /** `parts`: everything whose sources support the record. */
  const records: { id: string; orgId?: string; parts: { evidence: Evidence[] }[] }[] = [
    ...corpus.assertions.map((a) => ({ id: a.id, orgId: a.subjectId, parts: [a] })),
    ...corpus.rounds.map((r) => ({
      id: r.id,
      orgId: r.companyId,
      parts: [r, ...r.disclosures, ...r.participations],
    })),
    ...corpus.agreements.map((g) => ({
      id: g.id,
      orgId: g.parties.find((p) => p.role === "prime" || p.role === "recipient")?.orgId,
      parts: [g, ...g.valueStatements],
    })),
    ...corpus.acquisitions.map((q) => ({ id: q.id, orgId: q.targetId, parts: [q] })),
  ];
  const held = records.filter(
    ({ parts }) => !parts.some((x) => x.evidence.some((e) => shareable.has(e.sourceId))),
  );
  return new Map(held.map(({ id, orgId }) => [id, orgId]));
}

function compileCorpus(base: Corpus, options: CompileOptions): CompileResult {
  const { today, draftLabels, audience = "private" } = options;
  const warnings: string[] = [];
  const withheld = audience === "share" ? withheldFromShare(base) : new Map<string, string>();
  const shared = <T extends { id: string }>(records: T[]) =>
    records.filter((r) => !withheld.has(r.id));
  const corpus: Corpus = {
    ...base,
    rounds: shared(base.rounds),
    agreements: shared(base.agreements),
    acquisitions: shared(base.acquisitions),
  };
  const failures = inputFailures(corpus);
  const quality = qualityIssues(corpus, today);

  const orgs = new Map(corpus.organizations.map((o) => [o.id, o]));
  const sources = new Map(corpus.sources.map((s) => [s.id, s]));
  const recordById = new Map(recordsOf(corpus).map((r) => [r.id, r]));
  const taxonomy = new Map(corpus.taxonomy.map((t) => [t.id, t]));
  const segmentRef = (id: string): SegmentRef => {
    const node = taxonomy.get(id);
    if (!node) return { id, label: "Unclassified", sectorId: "", sectorLabel: "Unclassified" };
    const sector = node.parentId ? taxonomy.get(node.parentId)! : node;
    return { id: node.id, label: node.label, sectorId: sector.id, sectorLabel: sector.label };
  };
  const facts = new FactIndex(corpus, today, new Set(withheld.keys()));
  const verifiedValue = <T>(orgId: string, predicate: Predicate): T | null => {
    const f = facts.fact<T>(orgId, predicate);
    return f.state === "verified" ? f.value : null;
  };

  // ---- Universe membership --------------------------------------------------------------------
  const companies = corpus.organizations.filter((o) => o.kind === "company" && !o.mergedInto);
  const decisions = new Map(
    companies.map((o) => [
      o.id,
      verifiedValue<{ decision: string }>(o.id, "eligibility")?.decision,
    ]),
  );
  const universe = companies.filter((o) => {
    // Eligibility requires an evidenced Canadian HQ (country at minimum) and a classification.
    const hq = facts.fact<HqValue>(o.id, "hq_location");
    return (
      decisions.get(o.id) === "included" &&
      (hq.value ?? hq.alternatives?.[0]?.value)?.country === "CA" &&
      facts.fact(o.id, "classified_as").state === "verified"
    );
  });
  const universeIds = new Set(universe.map((o) => o.id));
  const outside = (id: string) => !universeIds.has(id);

  // ---- Records --------------------------------------------------------------------------------
  // An unverified (proposed) round is published only as a content-free "reported, not yet
  // verified" placeholder. A rejected, retracted or superseded round is not a lead and is never
  // published at all (found by the synthetic stress corpus, 2026-10-14).
  const rounds = corpus.rounds
    .filter((r) => universeIds.has(r.companyId) && !INACTIVE.has(r.verification))
    .map((r) => buildRoundView(r, sources));
  const verifiedRounds = rounds.filter((r) => r.verification === "verified");
  const programNames = new Map(corpus.programs.map((p) => [p.id, p.name]));
  const agreements = corpus.agreements.flatMap((g) => {
    const programName = g.programId
      ? programNames.get(g.programId)
      : // Government imports keep the program as published (TBS prog_name_en) on the record.
        g.externalIds.find((x) => x.system === "tbs-grants:program")?.value;
    return buildAgreementView(g, universeIds, programName ?? null) ?? [];
  });
  const lineage = corpus.assertions
    .filter((a) => a.predicate === "predecessor_of" && facts.publishable(a))
    .map((a) => ({ ...a, event: a.value as PredecessorValue }))
    .filter((a) => universeIds.has(a.subjectId) || universeIds.has(a.event.orgId));
  const acquisitions = corpus.acquisitions
    // Defect 4 (SELECTION.md): an acquisition is published when either side is in the universe, so an
    // acquirer's dossier lists the companies it bought. Same review gate as before.
    .filter(
      (q) =>
        hasValidReview("acquisition", q) &&
        (universeIds.has(q.targetId) || universeIds.has(q.acquirerId)),
    )
    .map((q) => ({
      ...pick(q, "id", "targetId", "acquirerId"),
      announcedOn: q.history.find((h) => h.state === "agreement_announced")?.date ?? null,
      completedOn: q.history.find((h) => h.state === "completed")?.date ?? null,
      // Anonymous-source prices are never exposed (P-18); only their count, for transparency.
      consideration: q.consideration,
      withheldReports: q.reportedConsideration.filter((r) => r.sourceBasis === "anonymous_sources")
        .length,
      sourceIds: q.evidence.map((e) => e.sourceId),
      citations: toCitations(q.evidence),
    }));

  // ---- Contextual organizations: only those that explain a published relationship ------------
  const contextual = new Set([
    ...lineage.flatMap((a) => [a.subjectId, a.event.orgId]).filter(outside),
    ...rounds.flatMap((r) =>
      r.participants.flatMap((p) => [p.investorId, ...(p.vehicleId ? [p.vehicleId] : [])]),
    ),
    ...agreements.flatMap((g) => g.parties.map((p) => p.orgId)).filter(outside),
    ...acquisitions.flatMap((q) => [q.acquirerId, q.targetId]).filter(outside),
  ]);
  for (const id of [...contextual]) {
    const manager = verifiedValue<string>(id, "managed_by");
    if (manager) contextual.add(manager);
  }

  // ---- Org views ------------------------------------------------------------------------------
  const assertionById = new Map(corpus.assertions.map((a) => [a.id, a]));
  const assertionsOut: Snapshot["assertions"] = {};
  const publishAssertions = (ids: string[]) => {
    for (const id of ids) {
      const a = assertionById.get(id)!;
      if (assertionsOut[id] || !(facts.publishable(a) || facts.isHistory(a))) continue;
      assertionsOut[id] = {
        id,
        label: PREDICATE_LABEL[a.predicate] ?? a.predicate,
        epistemic: a.epistemic,
        verification: facts.isHistory(a) ? "superseded" : "verified",
        evidence: toCitations(a.evidence),
        review: a.review && pick(a.review, "by", "at"),
      };
    }
  };

  const roundsByCompany = groupBy(rounds, (r) => r.companyId);
  /** Every organization of a published relationship, once per relationship. */
  const related = groupBy(
    [
      ...verifiedRounds.flatMap((r) => [r.companyId, ...r.participants.map((p) => p.investorId)]),
      ...agreements.flatMap((g) => [...g.attributions.map((a) => a.orgId), g.counterpartyId]),
    ],
    (id) => id,
  );

  const orgView = (o: Organization, scope: OrgView["scope"]): OrgView => {
    const isCompany = o.kind === "company";
    const history = lineage
      .filter((a) => a.subjectId === o.id || a.event.orgId === o.id)
      .map(({ id, subjectId, event }) => ({
        ...event,
        orgId: subjectId === o.id ? event.orgId : subjectId,
        direction: subjectId === o.id ? ("predecessor_of" as const) : ("successor_of" as const),
        assertionIds: [id],
      }));
    publishAssertions(history.flatMap((h) => h.assertionIds));
    history.sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.assertionIds[0]!.localeCompare(b.assertionIds[0]!),
    );
    const identifiers = facts
      .values<{ system: string; value: string }>(o.id, "registry_id")
      .filter(({ value }) => typeof value?.system === "string" && typeof value.value === "string");
    publishAssertions(identifiers.map(({ assertion }) => assertion.id));
    /** A fact to show: its assertions are published with it. */
    const fact = <T>(predicate: Predicate, map?: (v: unknown) => T): Fact<T> => {
      const f = facts.fact(o.id, predicate, map);
      publishAssertions([...f.assertionIds, ...(f.history ?? []).flatMap((h) => h.assertionIds)]);
      return f;
    };
    const legalName = fact<string>("legal_name");
    const hq = fact<HqValue>("hq_location");
    const founded = fact<number>("founded_year");
    const description = fact<string>("description");
    const segment = fact("classified_as", (v) => segmentRef(String(v)));
    const listing = fact<{ exchange: string; ticker: string }>("public_listing");
    const parent = fact<string>("subsidiary_of");
    const eligibility = fact<{
      decision: NonNullable<OrgView["eligibility"]>["decision"];
      rationale: string;
    }>("eligibility");
    const managedBy = fact<string>("managed_by");

    const hasParent = parent.state === "verified";
    const parentLink = hasParent ? facts.values(o.id, "subsidiary_of").slice(0, 1) : [];
    const parentHq = parent.value ? facts.fact<HqValue>(parent.value, "hq_location") : null;
    // Every other classification, once each; never the one already shown as the segment.
    const secondary = new Set(facts.values<string>(o.id, "classified_as").map((v) => v.value));
    secondary.delete(segment.value?.id ?? "");

    const research = Object.fromEntries(TOPICS.map((t) => [t, facts.researchState(o.id, t)]));
    const reported = roundsByCompany.get(o.id) ?? [];
    const known = reported.filter((r) => r.verification === "verified");
    const unverified = reported.length - known.length;
    const latest = latestBy(known, (r) => r.date ?? "");
    const totals = totalsByCurrency(known);
    const flags: string[] = [];
    if (unverified) flags.push(`${unverified} reported round(s) not yet verified`);
    if (known.some((r) => r.resolved.status === "unclear"))
      flags.push("Some round amounts are unclear and excluded from totals");
    if (totals.length > 1) flags.push("Totals shown per currency; not converted");

    let marketStatus: OrgView["marketStatus"] = "unknown";
    if (listing.state === "verified") marketStatus = "public";
    else if (isCompany && research.identity!.state !== "not_researched") marketStatus = "private";
    let status: OrgView["ownership"]["status"] = isCompany ? "independent" : "unknown";
    if (hasParent) status = "subsidiary";
    return {
      ...pick(o, "id", "slug", "name", "kind", "isDemo"),
      scope,
      legalName,
      hq,
      founded,
      description,
      segment,
      secondarySegments: [...secondary].map(segmentRef),
      listing,
      marketStatus,
      ownership: {
        status,
        parentId: parent.value,
        since: parentLink[0]?.assertion.validFrom ?? null,
        assertionIds: hasParent ? parent.assertionIds : [],
        parentState: parent.state,
        parentAsOf: parent.asOf,
        parentIsForeign: parentHq?.state === "verified" ? parentHq.value?.country !== "CA" : null,
        history: parentLink.map(({ assertion: { validFrom, validTo } }) => ({
          parentId: parent.value!,
          from: validFrom,
          to: validTo,
        })),
      },
      operating: acquisitions.some((q) => q.targetId === o.id) ? "acquired" : "operating",
      eligibility: eligibility.value && {
        ...pick(eligibility.value, "decision", "rationale"),
        assertionIds: eligibility.assertionIds,
      },
      lineage: history,
      managedBy: managedBy.value,
      managedByAssertionIds: managedBy.state === "verified" ? managedBy.assertionIds : [],
      identifiers: identifiers.map(({ value, assertion }) => ({
        ...pick(value, "system", "value"),
        assertionIds: [assertion.id],
      })),
      financing: isCompany
        ? {
            roundsKnown: known.length,
            roundsWithStatedAmount: known.filter((r) =>
              r.disclosures.some((d) => d.amount.amount !== null),
            ).length,
            roundsWithResolvedAmount: known.filter((r) => r.resolved.status === "resolved").length,
            totals,
            roundsInTotal: known.filter(countsTowardTotal).length,
            latestStage: latest?.label ?? null,
            latestRoundDate: latest?.date ?? null,
            flags,
          }
        : null,
      research,
      weight: Math.min(3, 0.8 + Math.log2(1 + (related.get(o.id)?.length ?? 0)) * 0.45),
    };
  };

  const organizations = [
    ...universe.map((o) => orgView(o, "universe")),
    ...[...contextual]
      .filter((id) => outside(id) && orgs.has(id))
      .map((id) => orgView(orgs.get(id)!, "contextual")),
  ];

  const placed = organizations.filter((o) => o.scope === "universe");
  const graph = buildGraph({
    companies: placed,
    lineage,
    rounds: verifiedRounds,
    agreements,
    corpus,
    previousPositions: options.previousPositions,
  });

  // ---- Coverage -------------------------------------------------------------------------------
  const pending = companies.filter((o) => outside(o.id));
  const pendingWith = (decision: string) =>
    pending.filter((o) => decisions.get(o.id) === decision).length;
  const excluded = pendingWith("excluded");
  // Included in principle, but HQ or classification evidence is not yet verified.
  const awaitingEvidence = pendingWith("included");
  const undecided = pending.length - excluded - awaitingEvidence;
  const inFamily = (family: AgreementView["family"]) =>
    agreements.filter((g) => g.family === family).length;
  const issueCounts: Record<string, number> = {};
  for (const { check, ids } of quality) issueCounts[check] = (issueCounts[check] ?? 0) + ids.length;
  const coverage: Snapshot["coverage"] = {
    isPilotSample: true,
    companiesDiscovered: companies.length,
    eligibilityDecided: companies.length - undecided,
    notInUniverse: { excluded, undecided, awaitingEvidence },
    inUniverse: universe.length,
    researchedByTopic: Object.fromEntries(
      TOPICS.map((topic) => {
        const researched = placed.filter(
          (o) => o.research[topic]!.state !== "not_researched",
        ).length;
        return [topic, { researched, notResearched: universe.length - researched }];
      }),
    ),
    quality: issueCounts,
    financing: {
      roundsKnown: verifiedRounds.length,
      roundsWithResolvedAmount: rounds.filter((r) => r.resolved.status === "resolved").length,
    },
    agreements: {
      procurement: inFamily("procurement"),
      grants: inFamily("grant_contribution"),
      partnerships: inFamily("partnership"),
      otherTransfers: inFamily("other_transfer"),
    },
  };
  if (pending.length)
    warnings.push(
      `${pending.length} companies not in the universe (eligibility or HQ evidence pending)`,
    );

  // ---- Sources actually cited by published content --------------------------------------------
  const cited = new Set([
    ...Object.values(assertionsOut).flatMap((a) => a.evidence.map((e) => e.sourceId)),
    ...rounds.flatMap((r) => r.sourceIds),
    ...agreements.flatMap((g) => [g, ...g.valueStatements].flatMap((x) => x.sourceIds)),
    ...acquisitions.flatMap((q) => q.sourceIds),
  ]);
  const sourcesOut: Snapshot["sources"] = {};
  for (const id of cited) {
    const source = sources.get(id);
    if (!source) continue;
    const { publisher, title, url, tier, kind, publishedOn, retrievedAt } = source;
    sourcesOut[id] = { id, publisher, title, url, tier, kind, publishedOn, retrievedAt };
  }

  // Old addresses of merged organizations redirect to the surviving one (DATA_SCHEMA §5).
  const redirects: Record<string, string> = {};
  for (const o of corpus.organizations) {
    const survivor = o.mergedInto && orgs.get(o.mergedInto);
    if (survivor && !survivor.mergedInto) redirects[o.slug] = survivor.slug;
  }

  const body = {
    taxonomy: corpus.taxonomy,
    organizations,
    ...(Object.keys(redirects).length ? { redirects } : {}),
    rounds,
    agreements,
    acquisitions,
    assertions: assertionsOut,
    sources: sourcesOut,
    graph,
    coverage,
  };

  // ---- Gates on what gets published ------------------------------------------------------------
  failures.push(
    ...[
      {
        gate: "edges-backed",
        message: "Edges without a backing record",
        ids: Object.values(graph.lenses)
          .flatMap((l) => ("bundles" in l ? [...l.edges, ...l.bundles] : l.edges))
          .filter((e) => e.recordIds.length === 0)
          .map((e) => e.id),
      },
      {
        // Claim-level citation gate (P-36): every published claim needs a usable citation.
        gate: "citation-coverage",
        message: "Published claims lack usable citations (docs/CITATIONS.md)",
        ids: auditCitations(body).map((p) => `${p.claim}: ${p.problem}`),
      },
    ].filter((f) => f.ids.length),
  );

  // ---- How each published record was verified (VERIFICATION.md section 6) -------------
  const verification: NonNullable<Snapshot["verification"]> = {};
  for (const id of [
    ...Object.keys(assertionsOut),
    ...[...verifiedRounds, ...agreements, ...acquisitions].map((r) => r.id),
  ]) {
    const draft = draftLabels?.[id];
    const record = recordById.get(id)!;
    if (draft) verification[id] = { kind: "draft", at: null, label: draft };
    else if (record.review)
      verification[id] = verificationView(
        id,
        record.review,
        [record, ...("disclosures" in record ? record.disclosures : [])].flatMap((x) => x.evidence),
        sources,
      );
  }

  const withheldByOrg: Record<string, number> = {};
  for (const orgId of withheld.values())
    if (orgId) withheldByOrg[orgId] = (withheldByOrg[orgId] ?? 0) + 1;
  // The hash covers the verification labels and the edition too, so a label-only change gets a new
  // snapshot file name (no stale cached copy).
  const contentHash = sha256(
    canonicalJson({ body, verification, audience, withheldByOrg, preview: !!draftLabels }),
  ).slice(0, 16);
  const ok = failures.length === 0;
  const snapshot: Snapshot = {
    meta: {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      snapshotVersion: contentHash,
      builtAt: new Date().toISOString(),
      isDemo: corpus.isDemo,
      contentHash,
      thresholdCad: 100_000,
      ...(audience === "share" ? { audience } : {}),
      ...(draftLabels ? { preview: true } : {}),
    },
    ...body,
    ...(Object.keys(verification).length ? { verification } : {}),
    ...(audience === "share" ? { withheldByOrg } : {}),
  };
  return { ok, failures, warnings, quality, snapshot: ok ? snapshot : null };
}
