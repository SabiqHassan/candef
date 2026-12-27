/**
 * Field resolution: turns assertions + research ledger into display facts with an explicit state.
 * Missing information never becomes a claim that nothing exists (P-19).
 */
import { groupBy, latestBy } from "../../src/domain/collections";
import type {
  Assertion,
  Corpus,
  Predicate,
  ResearchAttempt,
  ResearchTopic,
  Source,
} from "../../src/domain/schema/corpus";
import type { Fact, ResearchState } from "../../src/domain/schema/snapshot";
import { canonicalJson, hasIntactReview, hasValidReview } from "./hash";

/** Predicates that may hold only one value at a time; others are multi-valued (F-24 / §6). */
export const SINGLE_VALUED: ReadonlySet<Predicate> = new Set([
  "legal_name",
  "hq_location",
  "founded_year",
  "description",
  "eligibility",
  "public_listing",
  "subsidiary_of",
  "division_of",
  "managed_by",
]);

/** The research topic that covers a predicate, when it is not "identity". */
const TOPIC_OF: Partial<Record<Predicate, ResearchTopic>> = {
  total_raised_as_stated: "financing",
  description: "eligibility",
  classified_as: "eligibility",
  eligibility: "eligibility",
  role_held: "people",
};

/** States that end a record: it is no longer a current claim or a lead. */
export const INACTIVE = new Set(["superseded", "retracted", "rejected"]);

export class FactIndex {
  /** Current and proposed values by `subject|predicate`, never a rejected or replaced one. */
  private readonly current: Map<string, Assertion[]>;
  private readonly byId: Map<string, Assertion>;
  private readonly sources: Map<string, Source>;
  /** Attempts by `subject|topic`. */
  private readonly research: Map<string, ResearchAttempt[]>;
  /** Approved values that an approved correction (`supersedes`) of the same fact has replaced. */
  private readonly replaced = new Set<string>();

  constructor(
    corpus: Corpus,
    private readonly today: string,
    /** Share build: verified assertions no supporting source allows sharing (D-21 section 8). */
    private readonly withheld: ReadonlySet<string> = new Set(),
  ) {
    this.byId = new Map(corpus.assertions.map((a) => [a.id, a]));
    this.sources = new Map(corpus.sources.map((s) => [s.id, s]));
    this.research = groupBy(corpus.research, (r) => `${r.subjectId}|${r.topic}`);
    // Approving a correction does not edit the record it corrects, so the old one still says
    // `verified`. Without this both would count as current and the fact would read "disputed".
    for (const a of corpus.assertions) {
      if (!a.supersedes || !this.approved(a)) continue;
      const old = this.supersededBy(a);
      if (old && old.id !== a.id) this.replaced.add(old.id);
    }
    this.current = groupBy(
      corpus.assertions.filter((a) => !INACTIVE.has(a.verification) && !this.replaced.has(a.id)),
      (a) => `${a.subjectId}|${a.predicate}`,
    );
  }

  /** The earlier value of the same fact that `a` says it replaces, if it is on file. */
  private supersededBy(a: Assertion): Assertion | undefined {
    const old = a.supersedes ? this.byId.get(a.supersedes) : undefined;
    return old?.subjectId === a.subjectId && old.predicate === a.predicate ? old : undefined;
  }

  /** Evidence rule per predicate (§4). Demo corpora still have to satisfy it. */
  meetsEvidenceRule(a: Assertion): boolean {
    if (a.epistemic === "sourced_fact" && a.evidence.length === 0) return false;
    const srcs = a.evidence
      .map((e) => this.sources.get(e.sourceId))
      .filter((s): s is Source => !!s);
    if (srcs.length !== a.evidence.length) return false;
    if (srcs.some((s) => s.sourceBasis === "anonymous_sources")) return false;
    if (a.evidence.every((e) => e.locatorQuality === "related_link")) return false;
    if (a.predicate === "hq_location") {
      // City-level HQ needs first-party or filing evidence; a registry establishes province only.
      const v = a.value as { city: string | null } | null;
      const firstParty = srcs.some((s) => ["company_release", "filing"].includes(s.kind));
      if (v?.city && !firstParty) return false;
    }
    return true;
  }

  publishable(a: Assertion): boolean {
    return this.verifiedValue(a) && !this.withheld.has(a.id);
  }

  private approved(a: Assertion): boolean {
    return hasValidReview("assertion", a) && this.meetsEvidenceRule(a);
  }

  private verifiedValue(a: Assertion): boolean {
    return !this.replaced.has(a.id) && this.approved(a);
  }

  /** A once-approved value that a newer assertion replaced: shown as history, never as current. */
  isHistory(a: Assertion): boolean {
    return (
      (a.verification === "superseded" || this.replaced.has(a.id)) &&
      hasIntactReview("assertion", a) &&
      this.meetsEvidenceRule(a)
    );
  }

  /** Supersession chain behind a current assertion, newest first (DATA_SCHEMA §7). */
  private history<T>(current: Assertion, map: (v: unknown) => T): NonNullable<Fact<T>["history"]> {
    const out: NonNullable<Fact<T>["history"]> = [];
    const seen = new Set([current.id]);
    let cur = current;
    for (let old = this.supersededBy(cur); old && !seen.has(old.id); old = this.supersededBy(cur)) {
      seen.add(old.id);
      // A correction that only adds an end date repeats the value: nothing earlier to show.
      if (this.isHistory(old) && canonicalJson(old.value) !== canonicalJson(current.value))
        out.push({
          value: map(old.value),
          assertionIds: [old.id],
          asOf: old.asOf,
          replacedOn: cur.validFrom ?? cur.asOf,
        });
      cur = old;
    }
    return out;
  }

  researchState(subjectId: string, topic: ResearchTopic): ResearchState {
    const latest = latestBy(this.research.get(`${subjectId}|${topic}`) ?? [], (r) => r.at);
    if (!latest) return { state: "not_researched", lastAt: null, nextReview: null, outcome: null };
    const { at: lastAt, nextReview, outcome } = latest;
    const stale = nextReview !== null && nextReview < this.today;
    return { state: stale ? "stale" : "researched", lastAt, nextReview, outcome };
  }

  fact<T>(
    subjectId: string,
    predicate: Predicate,
    map: (v: unknown) => T = (v) => v as T,
  ): Fact<T> {
    const reported = this.current.get(`${subjectId}|${predicate}`) ?? [];
    const verified = reported.filter((a) => this.publishable(a));
    if (!verified.length) return this.missing(subjectId, predicate, reported);

    // Rule (b), defect 2 (SELECTION.md): for a single-valued predicate, a value whose validTo is in
    // the past is history, not a competing current value. It is shown as "previously …" with its end
    // date. Only when every value has ended does the compiler fall back to treating them all alike.
    const single = SINGLE_VALUED.has(predicate);
    const ended = (a: Assertion) => a.validTo !== null && a.validTo < this.today;
    const running = verified.filter((a) => !ended(a));
    const current = single && running.length ? running : verified;
    const first = current[0]!;
    const groups = [...groupBy(current, (a) => canonicalJson(a.value)).values()];
    if (single && groups.length > 1)
      return {
        value: null,
        state: "disputed",
        epistemic: first.epistemic,
        assertionIds: current.map((a) => a.id),
        asOf: first.asOf,
        alternatives: groups.map((g) => ({
          value: map(g[0]!.value),
          assertionIds: g.map((a) => a.id),
        })),
      };
    const preferred = current.find((a) => a.primary) ?? first;
    const history = [
      ...this.history(preferred, map),
      ...verified
        .filter((a) => !current.includes(a))
        .sort((x, y) => (x.validTo! < y.validTo! ? 1 : -1))
        .map((a) => ({
          value: map(a.value),
          assertionIds: [a.id],
          asOf: a.asOf,
          replacedOn: a.validTo,
        })),
    ];
    return {
      value: map(preferred.value),
      state: "verified",
      epistemic: preferred.epistemic,
      assertionIds: [preferred.id],
      asOf: preferred.asOf,
      // Every value has ended: say when, so an ended value is never read as current.
      ...(ended(preferred) ? { endedOn: preferred.validTo! } : {}),
      ...(history.length ? { history } : {}),
    };
  }

  /** Why a fact has no value to show. */
  private missing(subjectId: string, predicate: Predicate, reported: Assertion[]): Fact<never> {
    const fact = (
      state: Fact<never>["state"],
      assertionIds: string[] = [],
      asOf: string | null = null,
    ) => ({ value: null, state, epistemic: null, assertionIds, asOf });
    // Verified, but not shareable in this edition: say so rather than leave a silent gap.
    if (reported.some((a) => this.withheld.has(a.id) && this.verifiedValue(a)))
      return fact("withheld");
    // Something was reported but is not verified: the value is withheld.
    if (reported.length)
      return fact(
        "unconfirmed",
        reported.map((a) => a.id),
      );
    const { state, lastAt } = this.researchState(subjectId, TOPIC_OF[predicate] ?? "identity");
    return fact(state === "not_researched" ? "not_researched" : "not_found", [], lastAt);
  }

  /** Every publishable value of a multi-valued predicate. */
  values<T>(subjectId: string, predicate: Predicate): { value: T; assertion: Assertion }[] {
    return (this.current.get(`${subjectId}|${predicate}`) ?? [])
      .filter((a) => this.publishable(a))
      .map((a) => ({ value: a.value as T, assertion: a }));
  }
}
