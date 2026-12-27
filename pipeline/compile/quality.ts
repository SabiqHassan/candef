/**
 * Entity-resolution gate and data-quality checks (M3-C3, C4).
 *
 * Gate (fails the build): two live organizations that are evidently the same entity: a shared
 * registry identifier, or the same normalized name and kind. Resolve with `mergedInto` (same
 * entity) or `distinctFrom` (a recorded human decision that they differ).
 *
 * Checks (reported, never auto-fixed): patterns that usually mean double counting, misread values,
 * unsupported relationships or stale research. Each needs a human look; none changes the data.
 */
import { append, groupBy } from "../../src/domain/collections";
import type { Corpus, Organization, PredecessorValue } from "../../src/domain/schema/corpus";
import { isConsortiumName, nameKey } from "../research/names";
import { INACTIVE } from "./facts";

export interface GateFailure {
  gate: string;
  message: string;
  ids: string[];
}

export interface QualityIssue {
  check:
    | "possible-duplicate-round"
    | "row-arithmetic"
    | "cross-dataset-duplicate"
    | "no-party-of-record-counterparty"
    | "stale-research"
    | "consortium-attribution";
  message: string;
  ids: string[];
}

const live = (a: { verification: string }) => !INACTIVE.has(a.verification);

/** Every [record, organization] reference that must resolve; `all` adds allocations and research. */
export function organizationRefs(corpus: Corpus, all = false): [string, string][] {
  return [
    ...corpus.assertions.map((a) => [a.id, a.subjectId]),
    ...corpus.rounds.flatMap((r) =>
      [
        r.companyId,
        ...r.participations.flatMap((p) => [p.investorId, ...(p.vehicleId ? [p.vehicleId] : [])]),
      ].map((id) => [r.id, id]),
    ),
    ...corpus.agreements.flatMap((g) =>
      [...g.parties, ...(all ? g.allocations : [])].map((p) => [g.id, p.orgId]),
    ),
    ...corpus.acquisitions.flatMap((q) => [
      [q.id, q.targetId],
      [q.id, q.acquirerId],
    ]),
    ...(all ? corpus.research.map((r) => [r.id, r.subjectId]) : []),
  ] as [string, string][];
}

/** Gate: duplicate entities, broken merges, and values that must never enter the corpus. */
export function entityFailures(corpus: Corpus): GateFailure[] {
  const byId = new Map(corpus.organizations.map((o) => [o.id, o]));
  const active = corpus.organizations.filter((o) => !o.mergedInto);
  const taxonomy = new Set(corpus.taxonomy.map((t) => t.id));
  const facts = groupBy(corpus.assertions.filter(live), (a) => a.predicate);

  const lineage = (facts.get("predecessor_of") ?? []).map((a) => ({
    id: a.id,
    from: a.subjectId,
    to: (a.value as PredecessorValue).orgId,
  }));
  // Dropping the events nobody precedes, again and again, leaves only cycles and what follows them.
  let cyclic = lineage;
  for (let size = -1; size !== cyclic.length;) {
    size = cyclic.length;
    const successors = new Set(cyclic.map((e) => e.to));
    cyclic = cyclic.filter((e) => successors.has(e.from));
  }

  const failures: GateFailure[] = [
    {
      gate: "lineage-endpoints",
      message: "Predecessor events require distinct existing company entities, not merged aliases",
      ids: lineage
        .filter(
          ({ from, to }) =>
            from === to ||
            byId.get(from)?.kind !== "company" ||
            byId.get(to)?.kind !== "company" ||
            byId.get(to)?.mergedInto,
        )
        .map((e) => e.id),
    },
    {
      // Succession relates distinct legal entities: a cycle would make each its own ancestor.
      gate: "lineage-cycle",
      message: "Corporate predecessor history must be acyclic",
      ids: cyclic.map((e) => e.id),
    },
    {
      gate: "merge-target",
      message: "mergedInto must point to an existing organization that is not itself merged",
      ids: corpus.organizations
        .filter((o) => {
          const target = o.mergedInto ? byId.get(o.mergedInto) : null;
          return o.mergedInto && (!target || target.id === o.id || target.mergedInto);
        })
        .map((o) => `${o.id}->${o.mergedInto}`),
    },
    {
      // A merged organization is an alias. Records must be moved to the surviving organization
      // explicitly (approvals are hash-bound, so a merge never silently re-attributes reviewed facts).
      gate: "merged-reference",
      message:
        "Records still point at a merged organization; move them to the surviving one (and re-review)",
      ids: organizationRefs(corpus, true)
        .filter(([, id]) => byId.get(id)?.mergedInto)
        .map(([record, id]) => `${record}->${id}`),
    },
    {
      // A typo would silently show "Unclassified".
      gate: "dangling-taxonomy",
      message:
        "classified_as names a taxonomy ID that does not exist (typo, or taxonomy.yaml missing)",
      ids: (facts.get("classified_as") ?? [])
        .filter((a) => !taxonomy.has(String(a.value)))
        .map((a) => `${a.id}->${String(a.value)}`),
    },
    {
      gate: "eligibility-rationale",
      message: "An included company needs a written dual-use rationale citing evidence (D-16)",
      ids: (facts.get("eligibility") ?? [])
        .filter((a) => {
          const v = a.value as { decision?: string; rationale?: string } | null;
          return v?.decision === "included" && (v.rationale ?? "").trim().length < 20;
        })
        .map((a) => a.id),
    },
    {
      // Business addresses such as city or postal code are fine.
      gate: "no-contact-data",
      message: "Contact details (email, phone, fax) are never stored (D-17)",
      ids: corpus.assertions.filter((a) => live(a) && hasContactData(a.value)).map((a) => a.id),
    },
  ].filter((f) => f.ids.length);

  const pairs = new Set<string>();
  const flagDuplicates = (label: string, keysOf: (o: Organization) => string[]) => {
    const seen = new Map<string, Organization>();
    for (const o of active)
      for (const key of keysOf(o)) {
        const prev = seen.get(key);
        if (!prev) seen.set(key, o);
        else if (
          prev.id !== o.id &&
          !prev.distinctFrom?.includes(o.id) &&
          !o.distinctFrom?.includes(prev.id) &&
          !pairs.has(`${prev.id} ${o.id}`)
        ) {
          pairs.add(`${prev.id} ${o.id}`);
          failures.push({
            gate: "duplicate-entities",
            message: `Possible duplicate organizations (${label}); merge with mergedInto or record distinctFrom`,
            ids: [prev.id, o.id],
          });
        }
      }
  };
  const identifiers = new Map<string, string[]>();
  for (const a of facts.get("registry_id") ?? []) {
    const { system, value } = (a.value ?? {}) as { system?: string; value?: string };
    if (system && value) append(identifiers, a.subjectId, `${system}:${value.replace(/\s+/g, "")}`);
  }
  const legalNames = new Map<string, string[]>();
  for (const a of facts.get("legal_name") ?? [])
    if (typeof a.value === "string") append(legalNames, a.subjectId, a.value);
  flagDuplicates("same registry identifier", (o) => identifiers.get(o.id) ?? []);
  flagDuplicates("same normalized name and kind", (o) =>
    [o.name, ...(legalNames.get(o.id) ?? [])].map((name) => `${o.kind}|${nameKey(name)}`),
  );
  return failures;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
/** True when a value carries personal contact data: an email/phone/fax key, or an email address. */
function hasContactData(value: unknown): boolean {
  if (typeof value === "string") return EMAIL.test(value);
  if (Array.isArray(value)) return value.some(hasContactData);
  if (value && typeof value === "object")
    return Object.entries(value).some(
      ([k, v]) => /e-?mail|phone|telephone|fax|mobile/i.test(k) || hasContactData(v),
    );
  return false;
}

/** Months since year 0; a year-only date counts as mid-year. */
const monthIndex = (date: string | undefined): number | null => {
  if (!date) return null;
  const [year, month] = date.split("-");
  return Number(year) * 12 + (month ? Number(month) - 1 : 6);
};

/** Cumulative disclosure rows must add up: total = previous total + amendment delta. */
function rowProblems(rows: Corpus["agreements"][number]["disclosureRows"]): string[] {
  return rows.flatMap((row, k) => {
    if (row.totalValue === null) return [`${row.reportingPeriod}: total not stated`];
    const problems: string[] = [];
    const total = Number(row.totalValue);
    if (total < 0) problems.push(`${row.reportingPeriod}: negative total`);
    const previous = rows[k - 1]?.totalValue ?? null;
    if (row.instrument === "amendment" && row.amendmentValue !== null && previous !== null) {
      const expected = Number(previous) + Number(row.amendmentValue);
      // Values are rounded to cents independently, so allow one cent of difference.
      if (Math.abs(Math.round(expected * 100) - Math.round(total * 100)) > 1)
        problems.push(
          `${row.reportingPeriod}: total ${row.totalValue} ≠ previous + amendment (${expected.toFixed(2)})`,
        );
    }
    return problems;
  });
}

/** Data-quality checks; each issue lists the records a reviewer should open. */
export function qualityIssues(corpus: Corpus, today: string): QualityIssue[] {
  const issues: QualityIssue[] = [];

  // 1. Two live rounds of the same company and stage close in time, or citing the same source.
  const rounds = corpus.rounds.filter(live).map((round) => ({
    ...round,
    month: monthIndex(round.disclosures.map((d) => d.date).sort()[0]),
    sources: new Set(
      [round, ...round.disclosures].flatMap((x) => x.evidence.map((e) => e.sourceId)),
    ),
    label: round.roundLabelAsStated?.toLowerCase(),
  }));
  // Pairs are compared within one company only (comparing every pair in the corpus was quadratic in
  // the whole corpus: bench/stress, 2026-10-14).
  const byCompany = groupBy(rounds, (r) => r.companyId);
  for (const a of rounds) {
    const sameCompany = byCompany.get(a.companyId)!;
    for (const b of sameCompany.slice(sameCompany.indexOf(a) + 1)) {
      const sameStage = a.stage !== null && a.stage === b.stage;
      if (!sameStage && !(a.label && a.label === b.label)) continue;
      const close = a.month !== null && b.month !== null && Math.abs(a.month - b.month) <= 6;
      if (close || [...b.sources].some((s) => a.sources.has(s)))
        issues.push({
          check: "possible-duplicate-round",
          message: `Same company and ${sameStage ? "stage" : "label"}, ${close ? "within 6 months" : "citing the same source"}: one round recorded twice? Successive closes belong in one round's disclosures.`,
          ids: [a.id, b.id],
        });
    }
  }

  const agreements = corpus.agreements.filter(live);
  for (const g of agreements) {
    // 2. Row arithmetic.
    const problems = rowProblems(g.disclosureRows);
    if (problems.length)
      issues.push({
        check: "row-arithmetic",
        message: `Disclosure rows do not add up (missing row, or a delta read as a total?): ${problems.join("; ")}`,
        ids: [g.id],
      });

    // 4. The counterparty must be a party of record; a name in a description is not a relationship.
    const counterparties = g.parties.filter((p) => p.role === "buyer" || p.role === "funder");
    if (
      counterparties.length &&
      counterparties.every((p) => p.evidenceStrength !== "party_of_record")
    )
      issues.push({
        check: "no-party-of-record-counterparty",
        message: "Buyer or funder is only named in a description; no relationship edge is drawn",
        ids: [g.id],
      });

    // 6. A consortium string attributed to a single company without a disclosed allocation.
    for (const p of g.parties)
      if (
        (p.role === "prime" || p.role === "recipient") &&
        isConsortiumName(p.reportedName) &&
        !g.allocations.some((a) => a.orgId === p.orgId)
      )
        issues.push({
          check: "consortium-attribution",
          message: `"${p.reportedName}" names a group; attribute it as a consortium, not to one member`,
          ids: [g.id, p.orgId],
        });
  }

  // 3. The same contract identifier on two agreements (e.g. the TBS and CanadaBuys datasets).
  const byIdentifier = new Map<string, string[]>();
  for (const g of agreements)
    for (const { system, value } of g.externalIds) {
      // A program name (e.g. "tbs-grants:program") is shared by many agreements by design; it never
      // identifies one agreement, so it is not evidence of a duplicate.
      if (/(^|:)program$/i.test(system)) continue;
      const contractLike = /procurement|contract|solicitation/i.test(system);
      append(
        byIdentifier,
        contractLike ? `contract:${value.trim().toUpperCase()}` : `${system}:${value}`,
        g.id,
      );
    }
  for (const [key, all] of byIdentifier) {
    const ids = [...new Set(all)];
    if (ids.length > 1)
      issues.push({
        check: "cross-dataset-duplicate",
        message: `Identifier ${key} appears on ${ids.length} agreements: one agreement reported twice (in one dataset or across two) must not be counted twice`,
        ids,
      });
  }

  // 5. Research whose review date has passed (content freshness, not link health).
  const stale = [...groupBy(corpus.research, (r) => `${r.subjectId}:${r.topic}`)]
    .filter(([, attempts]) => {
      const { nextReview } = attempts.reduce((a, b) => (b.at > a.at ? b : a));
      return nextReview !== null && nextReview < today;
    })
    .map(([key]) => key);
  if (stale.length)
    issues.push({
      check: "stale-research",
      message: `${stale.length} research topic(s) are past their review date`,
      ids: stale,
    });

  return issues;
}
