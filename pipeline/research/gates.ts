/**
 * Research-build gates (M3-A4): a real build must contain no fixture data and no fixture approvals.
 * These run in addition to the compiler's own gates (`demo-isolation` etc.).
 */
import type { Corpus } from "../../src/domain/schema/corpus";
import { readTakedowns, takedownFailures } from "./takedown";

/** Reviews stamped by the demo sealer; they must never appear in the real corpus. */
const FIXTURE_REVIEWER = "demo-fixture";

export function researchBuildGates(corpus: Corpus) {
  const reviewed = [
    ...corpus.assertions,
    ...corpus.rounds,
    ...corpus.rounds.flatMap((r) => [
      ...r.disclosures,
      ...r.participations.map((p, i) => ({ ...p, id: `${r.id}#p${i}` })),
    ]),
    ...corpus.agreements,
    ...corpus.acquisitions,
  ];
  const found: [message: string, records: { id: string }[]][] = [
    ["Corpus is marked demo", corpus.isDemo ? [{ id: "(corpus)" }] : []],
    ["Organizations marked demo", corpus.organizations.filter((o) => o.isDemo)],
    [
      "Sources pointing at fixture URLs",
      corpus.sources.filter((s) => /example\.invalid/i.test(s.url)),
    ],
    [
      "Records carrying a fixture review",
      reviewed.filter((r) => r.review?.by === FIXTURE_REVIEWER),
    ],
    ["Records with demo epistemic class", reviewed.filter((r) => r.epistemic === "demo")],
  ];
  return found
    .filter(([, records]) => records.length)
    .map(([message, records]) => ({
      gate: "no-fixture-data",
      message,
      ids: records.map((r) => r.id),
    }));
}

/** Every check of a research folder beyond the compiler's own: fixtures and the takedown log. */
export const researchGates = (corpus: Corpus, root: string) => [
  ...researchBuildGates(corpus),
  ...takedownFailures(corpus, readTakedowns(root)),
];
