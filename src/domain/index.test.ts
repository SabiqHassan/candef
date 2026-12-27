import { describe, expect, it } from "vitest";
import { compile } from "../../pipeline/compile/compile";
import { generateDemoCorpus } from "../../pipeline/demo/generate";
import { coInvestors, compareNames, indexSnapshot, sectorExposure } from ".";

describe("compareNames", () => {
  it("orders numbers naturally and ignores case and accents", () => {
    expect(["Unit 10", "unit 2", "Unit 1"].sort(compareNames)).toEqual([
      "Unit 1",
      "unit 2",
      "Unit 10",
    ]);
    expect(compareNames("Éclair Systems", "eclair systems")).toBe(0);
    expect(["Zeta", "alpha", "Beta"].sort(compareNames)).toEqual(["alpha", "Beta", "Zeta"]);
  });
});

describe("investor analysis", () => {
  const ix = indexSnapshot(
    compile(generateDemoCorpus({ companies: 120 }), { today: "2026-10-13" }).snapshot!,
  );
  const [investor, portfolio] = [...ix.portfolio].sort((a, b) => b[1].size - a[1].size)[0]!;

  it("ranks co-investors by the companies both invested in", () => {
    const ranked = coInvestors(ix, investor);
    expect(ranked.length).toBeGreaterThan(1);
    expect(ranked.some((r) => r.id === investor)).toBe(false);
    for (const { id, companyIds } of ranked)
      expect(companyIds).toEqual([...ix.portfolio.get(id)!].filter((c) => portfolio.has(c)));
    const sizes = ranked.map((r) => r.companyIds.length);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  });

  it("shares out an investor's companies by sector", () => {
    const sectors = sectorExposure(ix, portfolio);
    expect(sectors.reduce((n, s) => n + s.n, 0)).toBe(portfolio.size);
    expect(sectors.reduce((n, s) => n + s.share, 0)).toBeCloseTo(1);
    expect(sectorExposure(ix, [])).toEqual([]);
  });
});
