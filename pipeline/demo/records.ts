/** Record builders shared by the demo and stress generators. Everything built here is fictional. */
import type {
  Agreement,
  AgreementParty,
  Assertion,
  Corpus,
  DisclosureRow,
  Evidence,
  Money,
  Organization,
  Provenance,
  Source,
  ValueBasis,
} from "../../src/domain/schema/corpus";

export const TODAY = "2026-10-13";

/** Seeded random draws (mulberry32). The order of the draws decides every generated record. */
export function random(seed: number) {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    rand,
    chance: (p: number) => rand() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!,
    int: (min: number, max: number) => min + Math.floor(rand() * (max - min + 1)),
  };
}

/** Adds records to `corpus`, numbered in the order they are created. */
export function recorder(corpus: Corpus, generator: "demo" | "stress", idDigits: number) {
  let count = 0;
  const nextId = (prefix: string) =>
    `${prefix}_${generator}_${(++count).toString(36).padStart(idDigits, "0")}`;
  /** `sealDemoCorpus` stamps the fixture review of verified records at the end. */
  const provenance = (
    evidence: Evidence[],
    verification: Provenance["verification"] = "verified",
  ): Provenance => ({
    epistemic: "sourced_fact",
    verification,
    evidence,
    review: null,
    createdBy: `${generator}-generator`,
  });
  return {
    nextId,
    /** How many ids were given out so far. */
    count: () => count,
    provenance,
    addSource(
      kind: Source["kind"],
      publisher: string,
      title: string,
      publishedOn: string | null,
      extra: Partial<Source> = {},
    ): string {
      const id = nextId("src");
      corpus.sources.push({
        id,
        kind,
        tier: tierOf(kind),
        publisher,
        title,
        url: `https://example.invalid/${generator}/${id}`,
        publishedOn,
        retrievedAt: `${TODAY}T00:00:00Z`,
        originGroup: `og:${id}`,
        textSha256: null,
        sourceBasis: "named",
        ...extra,
      });
      return id;
    },
    addAssertion(
      subjectId: string,
      predicate: Assertion["predicate"],
      value: unknown,
      evidence: Evidence[],
      extra: Partial<Assertion> = {},
    ): string {
      const id = nextId("asr");
      corpus.assertions.push({
        id,
        subjectId,
        predicate,
        value,
        primary: false,
        validFrom: null,
        validTo: null,
        asOf: null,
        supersedes: null,
        ...provenance(evidence),
        ...extra,
      });
      return id;
    },
    addAgreement(
      fields: Pick<Agreement, "id" | "family" | "type" | "title" | "parties" | "evidence"> &
        Partial<Agreement>,
    ) {
      corpus.agreements.push({
        programId: null,
        groupId: null,
        externalIds: [],
        currency: "CAD",
        disclosureRows: [],
        valueStatements: [],
        allocations: [],
        repayability: null,
        announcedOn: null,
        startOn: null,
        statusAsOf: { state: "unknown", asOf: TODAY },
        ...provenance(fields.evidence),
        ...fields,
      });
    },
  };
}

function tierOf(kind: Source["kind"]): Source["tier"] {
  if (kind === "registry" || kind === "gov_dataset") return "T1";
  return kind === "news" ? "T3" : "T2";
}

export const party = (
  org: Organization,
  role: AgreementParty["role"],
  reportedName = org.name,
): AgreementParty => ({ orgId: org.id, role, evidenceStrength: "party_of_record", reportedName });

export const originalRow = (
  reportingPeriod: string,
  value: string,
  endOnAsStated: string | null = "2027-03-31",
): DisclosureRow => ({
  reportingPeriod,
  instrument: "original",
  originalValue: value,
  amendmentValue: null,
  totalValue: value,
  endOnAsStated,
});

export const statement = (
  money: Money,
  stage: ValueBasis["stage"],
  evidence: Evidence[],
  optionsAndTaxes: "included" | "unknown" = "unknown",
): Agreement["valueStatements"][number] => ({
  money,
  basis: { options: optionsAndTaxes, taxes: optionsAndTaxes, stage },
  evidence,
});
