import { describe, expect, it } from "vitest";
import type { Disclosure } from "../../src/domain/schema/corpus";
import { formatFinancingSummary, formatMoney } from "../../src/domain/format";
import type { RoundView } from "../../src/domain/schema/snapshot";
import { countsTowardTotal, resolveRoundAmount, totalsByCurrency } from "./financing";

const disc = (
  amount: string | null,
  disclosure: Disclosure["amount"]["disclosure"],
  amountBasis: Disclosure["amountBasis"] = "cumulative_round_total",
): Disclosure =>
  ({
    id: `d_${amount}_${disclosure}`,
    date: "2026-03-12",
    amountBasis,
    amount: { amount, currency: "CAD", disclosure, asStated: "as stated" },
  }) as unknown as Disclosure;

describe("approximate round amounts", () => {
  it("shows an approximate total with its mark, never as undisclosed", () => {
    const r = resolveRoundAmount([disc("402505000", "approximate")]);
    expect(r.status).toBe("resolved");
    expect(r.money).toMatchObject({ amount: "402505000", disclosure: "approximate" });
    expect(formatMoney(r.money)).toBe("≈ CA$402.5M");
  });

  it("keeps the approximate mark on a sum that includes an approximate tranche", () => {
    const r = resolveRoundAmount([
      disc("10", "disclosed", "incremental"),
      disc("5", "approximate", "incremental"),
    ]);
    expect(r).toMatchObject({
      status: "resolved",
      money: { amount: "15", disclosure: "approximate" },
    });
  });

  it("still reports undisclosed when the source gave no amount", () => {
    expect(resolveRoundAmount([disc(null, "undisclosed")]).status).toBe("undisclosed");
    expect(resolveRoundAmount([disc(null, "approximate")]).status).toBe("undisclosed");
  });
});

describe("totals that include or leave out rounds", () => {
  const round = (amount: string, currency: string, disclosure: string): RoundView =>
    ({
      verification: "verified",
      proceeds: "primary",
      resolved: { status: "resolved", money: { amount, currency, disclosure, asStated: "" } },
    }) as unknown as RoundView;

  it("keeps the approximate mark and says how many rounds the total covers", () => {
    const rounds = [
      round("402505000", "CAD", "approximate"),
      round("115018400", "unknown", "disclosed"),
      round("10000000", "unknown", "disclosed"),
    ];
    const summary = formatFinancingSummary({
      totals: totalsByCurrency(rounds),
      roundsKnown: 3,
      roundsWithResolvedAmount: 3,
      roundsWithStatedAmount: 3,
      roundsInTotal: rounds.filter(countsTowardTotal).length,
    });
    expect(summary.headline).toBe("≈ CA$402.5M");
    expect(summary.note).toContain("The total covers 1;");
  });

  it("adds no mark or note when every amount is exact and counted", () => {
    const rounds = [round("5", "USD", "disclosed"), round("7", "USD", "disclosed")];
    expect(totalsByCurrency(rounds)).toEqual([{ currency: "USD", amount: "12" }]);
    expect(
      formatFinancingSummary({
        totals: totalsByCurrency(rounds),
        roundsKnown: 2,
        roundsWithResolvedAmount: 2,
        roundsInTotal: 2,
      }).note,
    ).toBe("2 of 2 verified rounds state an amount");
  });
});
