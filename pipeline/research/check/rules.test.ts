/** The single rules behind the check. All companies, rows and amounts are fictional. */
import { describe, expect, it } from "vitest";
import type { Corpus } from "../../../src/domain/schema/corpus";
import { corporationOf, isRecordedName, legalFormClass } from "./company";
import { corpus, DEPT, ORG, round } from "./fixture.test-helpers";
import { legalFormRisks } from "./government";
import { scopeFrom, scopeRecords } from "./run";
import { duplicateRounds, roundNormalization } from "./sane";

describe("company names", () => {
  it("compares legal elements by class", () => {
    expect(legalFormClass("Fictional Alpha Incorporated")).toBe("inc");
    expect(legalFormClass("FICTIONAL ALPHA LTÉE")).toBe("ltd");
    expect(legalFormClass("Fictional Alpha")).toBeNull();
  });
  it("needs the same legal element once one is recorded", () => {
    expect(isRecordedName("fictional alpha inc.", ["Fictional Alpha"])).toBe(true);
    expect(
      isRecordedName("fictional alpha inc.", ["Fictional Alpha", "Fictional Alpha Ltd."]),
    ).toBe(false);
    expect(isRecordedName("fictional alpha labs inc.", ["Fictional Alpha"])).toBe(false);
  });
  it("reads both names of a bilingual registry page", () => {
    const page = "corporate name: fictional alpha inc. alpha fictif ltee status: active";
    expect(corporationOf(page)).toEqual(["fictional alpha inc.", "alpha fictif ltee"]);
    expect(corporationOf("a news story")).toBeNull();
  });
  it("flags a cited row naming the predecessor (same name, different legal element)", () => {
    const rows = {
      contracts: new Map([
        [
          "C-FICT-1",
          [{ reference_number: "C-FICT-1", vendor_name: "FICTIONAL ALPHA INC." } as never],
        ],
      ]),
      grants: new Map(),
    };
    const risks = legalFormRisks(
      [
        {
          sourceId: "src_54baa50305c0",
          locator: "reference_number=C-FICT-1",
          locatorQuality: "metadata",
        },
      ],
      rows,
      ["Fictional Alpha", "Fictional Alpha Ltd."],
    );
    expect(risks).toHaveLength(1);
    expect(risks[0]!.rowName).toBe("FICTIONAL ALPHA INC.");
  });
});

describe("rounds", () => {
  it("catches a tranche recorded as the round total, a missing currency, two finals and a future date", () => {
    const r = round("fin_fict", "src_a");
    r.disclosures = [
      {
        ...r.disclosures[0]!,
        id: "d1",
        date: "2024-01-10",
        kind: "first_close",
        amount: { ...r.disclosures[0]!.amount, amount: "10000000" },
      },
      {
        ...r.disclosures[0]!,
        id: "d2",
        date: "2024-06-10",
        kind: "final",
        amount: { ...r.disclosures[0]!.amount, amount: "4000000" },
      },
      {
        ...r.disclosures[0]!,
        id: "d3",
        date: "2099-01-01",
        kind: "final",
        amount: { ...r.disclosures[0]!.amount, currency: "unknown", asStated: "$12 million" },
      },
    ];
    const p = roundNormalization(r, "2026-10-20").join(" | ");
    expect(p).toMatch(/tranche/);
    expect(p).not.toMatch(/currency/); // d3's bare "$" with an unknown currency is legitimate
    const named = round("fin_named", "src_a");
    named.disclosures = [
      {
        ...named.disclosures[0]!,
        amount: { ...named.disclosures[0]!.amount, currency: "unknown", asStated: "US$12 million" },
      },
    ];
    expect(roundNormalization(named, "2026-10-20").join(" ")).toMatch(/names a currency/);
    expect(p).toMatch(/more than one final/);
    expect(p).toMatch(/future/);
  });
  it("finds a likely duplicate round", () => {
    const a = round("fin_a", "src_a");
    const b = { ...round("fin_b", "src_a") };
    b.disclosures = [{ ...b.disclosures[0]!, date: "2024-06-20" }];
    const both = { rounds: [a, b] } as unknown as Corpus;
    expect(duplicateRounds(a, both)[0]).toMatch(/fin_b/);
    // A rounded figure is the same amount; another currency is not.
    const amount = b.disclosures[0]!.amount;
    b.disclosures[0]!.amount = { ...amount, amount: "12004000" };
    expect(duplicateRounds(a, both)).toHaveLength(1);
    b.disclosures[0]!.amount = { ...amount, currency: "CAD" };
    expect(duplicateRounds(a, both)).toEqual([]);
    b.disclosures[0]!.amount = { ...amount, currency: "unknown" };
    expect(duplicateRounds(a, both)).toHaveLength(1);
  });
});

describe("scope", () => {
  const c = corpus();
  const records = [
    { id: "a1", orgId: ORG },
    { id: "a2", orgId: ORG },
    { id: "d1", orgId: DEPT },
  ];
  it("keeps all records when there is no scope, or only those of the chosen organizations", () => {
    expect(scopeRecords(records, c, undefined)).toHaveLength(3);
    expect(scopeRecords(records, c, ["fict-alpha"]).map((r) => r.id)).toEqual(["a1", "a2"]);
  });
  it("refuses an unknown organization or cohort instead of silently checking nothing", () => {
    expect(() => scopeRecords(records, c, ["no-such-org"])).toThrow(/unknown organization/);
    expect(() => scopeFrom(undefined, undefined)).toThrow(/say what to check/);
    expect(() => scopeFrom("batch999", undefined)).toThrow(/unknown cohort/);
    const scope = scopeFrom(undefined, "one, two,three");
    expect(scope).toMatchObject({ companies: ["one", "two", "three"], records: null });
    expect(scope.name).toMatch(/^one-and-2-more-[0-9a-f]{6}$/);
    // Another list must not overwrite this one's files.
    expect(scopeFrom(undefined, "one,two,four").name).not.toBe(scope.name);
    expect(scopeFrom(undefined, "one").name).toBe("one");
  });
});
