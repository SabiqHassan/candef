/**
 * Review binding (DATA_SCHEMA §3, P-19): an approval is a hash over the canonical content of the
 * record it approves. The compiler recomputes the hash; any edit after review invalidates it.
 */
import { createHash } from "node:crypto";
import type {
  Acquisition,
  Agreement,
  Assertion,
  Corpus,
  Disclosure,
  FinancingRound,
  Participation,
  Provenance,
} from "../../src/domain/schema/corpus";

/** JSON with recursively sorted keys, so semantically equal content hashes equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  const fields = Object.keys(object)
    .sort()
    .filter((k) => object[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(object[k])}`);
  return `{${fields.join(",")}}`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** What an approval covers, per record type. Changing a list voids every approval of that type. */
const REVIEWED_FIELDS = {
  assertion: ["subjectId", "predicate", "value", "primary", "validFrom", "validTo"],
  round: [
    "companyId",
    "eventState",
    "roundLabelAsStated",
    "stage",
    "instrument",
    "proceeds",
    "participantsCompleteness",
  ],
  disclosure: ["date", "kind", "amount", "amountBasis", "amountNature"],
  participation: ["reportedName", "investorId", "vehicleId", "role"],
  agreement: [
    "family",
    "type",
    "sourceClassification",
    "title",
    "parties",
    "disclosureRows",
    "valueStatements",
    "allocations",
    "repayability",
  ],
  acquisition: ["targetId", "acquirerId", "history", "consideration", "reportedConsideration"],
} satisfies {
  assertion: (keyof Assertion)[];
  round: (keyof FinancingRound)[];
  disclosure: (keyof Disclosure)[];
  participation: (keyof Participation)[];
  agreement: (keyof Agreement)[];
  acquisition: (keyof Acquisition)[];
};
export type ReviewedKind = keyof typeof REVIEWED_FIELDS;

/** Fields hashed under another name than their own; existing approvals fix these names. */
const HASHED_AS: Record<string, string> = {
  roundLabelAsStated: "label",
  participantsCompleteness: "completeness",
  kind: "dkind",
  amountBasis: "basis",
  amountNature: "nature",
  disclosureRows: "rows",
  valueStatements: "statements",
  reportedConsideration: "reported",
};

type ReviewedRecord = Provenance & Record<string, unknown>;

function canonicalContent(kind: ReviewedKind, record: ReviewedRecord): object {
  const content: Record<string, unknown> = {
    kind,
    epistemic: record.epistemic,
    ev: record.evidence,
  };
  for (const field of REVIEWED_FIELDS[kind]) content[HASHED_AS[field] ?? field] = record[field];
  // Only when present, so the hash of every record without one is unchanged.
  if (!content.sourceClassification) delete content.sourceClassification;
  return content;
}

/**
 * Content hashes memoised for the duration of one compile (see `withReviewHashCache`). The compiler
 * checks the same record many times (every fact, view and gate); recomputing the canonical hash each
 * time was the largest compile cost at scale (bench/stress, 2026-10-14). Outside a compile there is
 * no cache: review tools and tests always recompute.
 */
let hashCache: WeakMap<object, string> | null = null;

/**
 * Runs `fn` with review hashes memoised per record object. Only safe while records are not
 * modified, which holds inside `compile` (it works on its own parsed copy of the corpus).
 */
export function withReviewHashCache<T>(fn: () => T): T {
  hashCache = new WeakMap();
  try {
    return fn();
  } finally {
    hashCache = null;
  }
}

export function reviewHashFor(kind: ReviewedKind, record: ReviewedRecord): string {
  const cached = hashCache?.get(record);
  if (cached) return cached;
  const hash = sha256(canonicalJson(canonicalContent(kind, record)));
  hashCache?.set(record, hash);
  return hash;
}

/**
 * True when a record's review still matches its content, whatever its current state. Used only to
 * show a superseded value as history; a current value always needs `hasValidReview`.
 */
export function hasIntactReview(kind: ReviewedKind, record: ReviewedRecord): boolean {
  return record.review !== null && record.review.hash === reviewHashFor(kind, record);
}

/** True only for a verified record whose review hash matches its current content. */
export function hasValidReview(kind: ReviewedKind, record: ReviewedRecord): boolean {
  return record.verification === "verified" && hasIntactReview(kind, record);
}

/**
 * DEMO ONLY: stamp a fixture review on every record marked `verified`. Real corpora are reviewed
 * exclusively by the owner via the review CLI; the compiler refuses sealed records outside demo
 * builds (gate `demo-isolation` + reviewer check).
 */
export function sealDemoCorpus(corpus: Corpus, at: string): Corpus {
  if (!corpus.isDemo) throw new Error("sealDemoCorpus may only be used on demo corpora");
  const seal = <T extends ReviewedRecord>(kind: ReviewedKind, record: T): T =>
    // Superseded fixtures were verified when approved, so they carry a review too.
    record.verification === "verified" || record.verification === "superseded"
      ? { ...record, review: { by: "demo-fixture", at, hash: reviewHashFor(kind, record) } }
      : record;
  return {
    ...corpus,
    assertions: corpus.assertions.map((a) => seal("assertion", a)),
    rounds: corpus.rounds.map((r) =>
      seal("round", {
        ...r,
        disclosures: r.disclosures.map((d) => seal("disclosure", d)),
        participations: r.participations.map((p) => seal("participation", p)),
      }),
    ),
    agreements: corpus.agreements.map((g) => seal("agreement", g)),
    acquisitions: corpus.acquisitions.map((q) => seal("acquisition", q)),
  };
}
