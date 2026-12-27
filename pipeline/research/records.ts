import type {
  Acquisition,
  Agreement,
  Assertion,
  Corpus,
  FinancingRound,
  Provenance,
} from "../../src/domain/schema/corpus";
import { sealDemoCorpus, type ReviewedKind } from "../compile/hash";

/** A record the owner decides on as one unit; a round is decided with everything in it. */
export type OwnerRecord =
  | { kind: "assertion"; record: Assertion }
  | { kind: "round"; record: FinancingRound }
  | { kind: "agreement"; record: Agreement }
  | { kind: "acquisition"; record: Acquisition };

export function ownerRecords(c: Corpus): OwnerRecord[] {
  return [
    ...c.assertions.map((record) => ({ kind: "assertion" as const, record })),
    ...c.rounds.map((record) => ({ kind: "round" as const, record })),
    ...c.agreements.map((record) => ({ kind: "agreement" as const, record })),
    ...c.acquisitions.map((record) => ({ kind: "acquisition" as const, record })),
  ];
}

interface Part {
  kind: ReviewedKind;
  record: Provenance & { id?: string };
  /** Where the part sits inside the record. */
  path: (string | number)[];
}

/** What a decision on a record covers: itself and, for a round, everything in it. */
export function partsOf({ kind, record }: OwnerRecord): [Part, ...Part[]] {
  const whole = { kind, record, path: [] };
  if (kind !== "round") return [whole];
  return [
    whole,
    ...record.disclosures.map((r, i) => ({
      kind: "disclosure" as const,
      record: r,
      path: ["disclosures", i],
    })),
    ...record.participations.map((r, i) => ({
      kind: "participation" as const,
      record: r,
      path: ["participations", i],
    })),
  ];
}

/** Records awaiting the owner. */
export const proposedRecords = (c: Corpus) =>
  ownerRecords(c).filter((r) => r.record.verification === "proposed");

export const proposedRecordCount = (c: Corpus) => proposedRecords(c).length;

/** The organizations a record can be approved under (agreements: as recipient or prime). */
export function approvalOrgs({ kind, record }: OwnerRecord): string[] {
  switch (kind) {
    case "assertion":
      return [record.subjectId];
    case "round":
      return [record.companyId];
    case "agreement":
      return record.parties
        .filter((p) => p.role === "prime" || p.role === "recipient")
        .map((p) => p.orgId);
    case "acquisition":
      return [record.targetId];
  }
}

/** The corpus as if proposed records were approved: in memory only, sealed as demo data. */
export function approvedCorpus(
  corpus: Corpus,
  today: string,
  /** Only these record IDs are approved; every proposed record when omitted. */
  only?: ReadonlySet<string>,
): Corpus {
  const verify = <T extends { verification: string }>(r: T): T =>
    r.verification === "proposed" ? { ...r, verification: "verified" } : r;
  const approve = <T extends { id: string; verification: string }>(r: T): T =>
    !only || only.has(r.id) ? verify(r) : r;
  return sealDemoCorpus(
    {
      ...corpus,
      isDemo: true,
      organizations: corpus.organizations.map((o) => ({ ...o, isDemo: true })),
      assertions: corpus.assertions.map(approve),
      // A round's disclosures and participations have no review unit of their own: they follow it.
      rounds: corpus.rounds.map((r) =>
        !only || only.has(r.id)
          ? {
              ...verify(r),
              disclosures: r.disclosures.map(verify),
              participations: r.participations.map(verify),
            }
          : r,
      ),
      agreements: corpus.agreements.map(approve),
      acquisitions: corpus.acquisitions.map(approve),
    },
    `${today}T00:00:00Z`,
  );
}
