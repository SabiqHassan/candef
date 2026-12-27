import { expect, it } from "vitest";
import type { Review, Source } from "../../src/domain/schema/corpus";
import { generateDemoCorpus } from "../demo/generate";
import { compile } from "./compile";

const label = (
  basis: NonNullable<Review["basis"]>["kind"] | undefined,
  source: Partial<Source> = {},
) => {
  const corpus = generateDemoCorpus({ companies: 5 });
  const a = corpus.assertions.find((x) => x.predicate === "description")!;
  const s = corpus.sources.find((x) => x.id === a.evidence[0]!.sourceId)!;
  Object.assign(s, { publisher: "Acme", title: "newsroom", ...source });
  if (basis) a.review = { ...a.review!, basis: { kind: basis, rule: "t@1", batch: null } };
  return compile(corpus, { today: "2026-10-13" }).snapshot!.verification![a.id]!.label;
};

it("says in plain words how a record was verified", () => {
  expect(label(undefined)).toBe("Reviewed by the owner against Acme");
  expect(label("tier2_source_check")).toBe(
    "Confirmed in Acme's newsroom; independently re-found, checked 2026-10-13",
  );
  expect(label("policy_clearance")).toBe(
    "Passed CANDEF's verification checks against Acme; batch accepted by the owner 2026-10-13",
  );
  expect(label("owner_judgement")).toBe("CANDEF assessment, reviewed by the owner");
  expect(label("tier1_dataset_match")).toBe(
    "Matches the federal grants dataset, checked 2026-10-13",
  );
  expect(label(undefined, { kind: "licensed_database" })).toBe(
    "Reported by Acme (licensed); original source not found",
  );
});
