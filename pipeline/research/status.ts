/**
 * Pilot progress at a glance (`candef status`): per company, the eligibility decision, the state of
 * each research topic, how many records await review, and whether it is published.
 */
import type { Corpus } from "../../src/domain/schema/corpus";
import type { ResearchState } from "../../src/domain/schema/snapshot";
import { compile } from "../compile/compile";
import { FactIndex } from "../compile/facts";

const HEADER = [
  "Company",
  "Eligibility",
  "Identity",
  "Financing",
  "Agreements",
  "Elig. research",
  "Proposed",
  "Published",
];

function topicLabel({ state, outcome }: ResearchState): string {
  if (state === "not_researched") return "—";
  if (state === "stale") return "stale";
  if (outcome === "none_found") return "none";
  return outcome === "partial" ? "partial" : "done";
}

/** A table with one line per company, or null when research/ holds none. */
export function pilotStatus(corpus: Corpus, today: string): string | null {
  const facts = new FactIndex(corpus, today);
  const { snapshot } = compile(corpus, { today });
  const published = new Set(
    snapshot?.organizations.filter((o) => o.scope === "universe").map((o) => o.id),
  );
  const eligibility = (id: string) => {
    const { state, value } = facts.fact<{ decision: string }>(id, "eligibility");
    if (state === "verified") return value?.decision ?? "?";
    return state === "unconfirmed" ? "proposed" : "—";
  };
  const proposedFor = (id: string) =>
    [
      ...corpus.assertions.filter((a) => a.subjectId === id),
      ...corpus.rounds.filter((r) => r.companyId === id),
      ...corpus.agreements.filter((g) => g.parties.some((p) => p.orgId === id)),
    ].filter((r) => r.verification === "proposed").length;

  const rows = corpus.organizations
    .filter((o) => o.kind === "company" && !o.mergedInto)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((o) => [
      o.name,
      eligibility(o.id),
      ...(["identity", "financing", "agreements", "eligibility"] as const).map((topic) =>
        topicLabel(facts.researchState(o.id, topic)),
      ),
      String(proposedFor(o.id)),
      published.has(o.id) ? "yes" : "no",
    ]);
  if (!rows.length) return null;
  const widths = HEADER.map((_, i) => Math.max(...[HEADER, ...rows].map((r) => r[i]!.length)));
  return [HEADER, widths.map((w) => "-".repeat(w)), ...rows]
    .map((cells) => cells.map((c, i) => c.padEnd(widths[i]!)).join("  "))
    .join("\n");
}
