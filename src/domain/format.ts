import type { Money } from "./schema/corpus";
import type { FieldState, MoneyTotal, FinancingSummary } from "./schema/snapshot";

const COMPACT = { notation: "compact", maximumFractionDigits: 1 } as const;
const plain = new Intl.NumberFormat("en-CA", COMPACT);
export const compactNumber = (n: number): string => plain.format(n);

// Creating an Intl formatter is slow (about 100 times slower than using one); one per currency.
const formatters = new Map<string, Intl.NumberFormat>();
function formatterOf(currency: string): Intl.NumberFormat {
  const formatter =
    formatters.get(currency) ??
    new Intl.NumberFormat("en-CA", { style: "currency", currency, ...COMPACT });
  formatters.set(currency, formatter);
  return formatter;
}

/** Currency-explicit compact money ("CA$12.5M", "US$92M"). Never converts currencies. */
export function formatAmount(amount: string | number, currency: string): string {
  const n = Number(amount);
  if (currency === "unknown") return `${compactNumber(n)} (currency not stated)`;
  try {
    const text = formatterOf(currency).format(n);
    // en-CA renders CAD as a bare "$"; this product mixes CAD and USD, so CAD is always explicit.
    return currency === "CAD" ? text.replace(/^(-?)\$/, "$1CA$") : text;
  } catch {
    return `${currency} ${compactNumber(n)}`;
  }
}

export function formatMoney(m: Money | null): string {
  if (m?.disclosure === "not_applicable") return "No monetary value";
  if (!m || m.disclosure === "undisclosed" || m.amount === null) return "Undisclosed";
  // A single amount disclosed as a range is its upper bound (e.g. a price with an earn-out).
  const prefix = { approximate: "≈ ", range: "up to ", disclosed: "" }[m.disclosure];
  return prefix + formatAmount(m.amount, m.currency);
}

export function formatTotals(totals: MoneyTotal[]): string {
  return totals
    .map((t) => (t.approximate ? "≈ " : "") + formatAmount(t.amount, t.currency))
    .join(" + ");
}

/** A missing primary-funding total does not mean the sources withheld every round's amount. */
export function formatFinancingSummary({
  totals,
  roundsKnown,
  roundsWithResolvedAmount,
  roundsWithStatedAmount: stated = roundsWithResolvedAmount,
  roundsInTotal = stated,
}: Omit<FinancingSummary, "latestStage" | "latestRoundDate" | "flags">) {
  const coverage = `${stated} of ${roundsKnown} verified rounds state an amount`;
  const reason = "proceeds, currency or amount basis do not support";
  if (!totals.length)
    return stated
      ? {
          headline: "No total",
          note: `${coverage}. Their ${reason} a primary funding total`,
        }
      : { headline: "Undisclosed", note: coverage };
  // Without this, a total that leaves rounds out reads as the sum of all of them.
  const partial =
    roundsInTotal < stated
      ? `. The total covers ${roundsInTotal}; the others' ${reason} adding them`
      : "";
  return { headline: formatTotals(totals), note: coverage + partial };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Preserves partial-date precision: "2024", "Mar 2024", "12 Mar 2024". */
export function formatPartialDate(d: string | null): string {
  if (!d) return "Date not stated";
  const [y, m, day] = d.split("-");
  if (!m) return y!;
  const month = MONTHS[Number(m) - 1] ?? m;
  return day ? `${Number(day)} ${month} ${y}` : `${month} ${y}`;
}

export const STATE_LABEL: Record<FieldState, string> = {
  verified: "Verified",
  unconfirmed: "Reported, not yet verified",
  undisclosed: "Undisclosed",
  not_found: "Not found in reviewed sources",
  not_researched: "Not yet researched",
  disputed: "Sources disagree",
  withheld: "Not shown in this edition",
};

export const STAGE_LABEL: Record<string, string> = {
  pre_seed: "Pre-seed",
  seed: "Seed",
  series_a: "Series A",
  series_b: "Series B",
  series_c: "Series C",
  series_d_plus: "Series D+",
  growth: "Growth",
};

export const BASIS_LABEL: Record<string, string> = {
  award_value: "award value",
  amended_total: "total after amendments",
  awarded: "award value",
  maximum: "maximum potential value",
  announced: "announced value",
  realized: "realized amount",
  unknown: "basis not stated",
};
