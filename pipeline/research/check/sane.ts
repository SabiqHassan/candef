/** Dates, currencies, tranches and duplicates of financing rounds: mistakes a page cannot show. */
import type { Corpus, Disclosure, FinancingRound } from "../../../src/domain/schema/corpus";
import { INACTIVE } from "../../compile/facts";

const CURRENCY_NAMES = {
  USD: /US\$|USD|\bUS\b/i,
  CAD: /CA\$|C\$|CAD|CDN|\bCanadian\b/i,
  EUR: /€|EUR|\beuro\b/i,
  GBP: /£|GBP|\bpound\b/i,
};
/** The currencies the stated amount of a disclosure names. */
export const namedCurrencies = ({ amount }: Disclosure) =>
  Object.entries(CURRENCY_NAMES).flatMap(([code, re]) => (re.test(amount.asStated) ? code : []));

const PARTIAL_DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;

/** What is malformed about a round's dates, currencies, amounts and disclosure sequence. */
export function roundNormalization(r: FinancingRound, today: string): string[] {
  const problems: string[] = [];
  for (const disclosure of r.disclosures) {
    const { id, date, amount: money } = disclosure;
    if (!PARTIAL_DATE.test(date)) problems.push(`${id}: date "${date}" is not a valid date`);
    else if (date > today) problems.push(`${id}: date ${date} is in the future`);
    if (money.amount === null) continue;
    if (Number(money.amount) <= 0) problems.push(`${id}: amount is not positive`);
    // A source that writes a bare "$" leaves the currency unknown, and recording it as unknown is
    // correct (never assume CAD or USD). It is a problem only when the stated text names a
    // currency the record left out.
    if (money.currency === "unknown" && namedCurrencies(disclosure).length === 1)
      problems.push(
        `${id}: the stated amount "${money.asStated}" names a currency but the record says unknown`,
      );
  }
  if (r.disclosures.filter((d) => d.kind === "final").length > 1)
    problems.push("more than one final close");
  const totals = r.disclosures
    .filter((d) => d.amountBasis === "cumulative_round_total" && d.amount.amount)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => d.amount);
  totals.slice(1).forEach((total, i) => {
    const before = totals[i]!;
    if (total.currency === before.currency && Number(total.amount) < Number(before.amount))
      problems.push(
        `cumulative total falls from ${before.amount} to ${total.amount}: a tranche recorded as a round total?`,
      );
  });
  return problems;
}

/** The amount to three significant digits, so 402,505,000 equals a rounded 402,500,000. */
const rounded = (d: Disclosure) => d.amount.amount && Number(d.amount.amount).toPrecision(3);
/** Days since 1970; a year or month counts from its middle. */
const day = ({ date }: Disclosure) =>
  Date.parse(date.length === 4 ? `${date}-07-01` : date.length === 7 ? `${date}-15` : date) / 864e5;

/** Other live rounds of the same company with an equal amount, and any date within 90 days. */
export function duplicateRounds(r: FinancingRound, corpus: Corpus): string[] {
  const sameAmount = (x: Disclosure, y: Disclosure) => {
    const currencies = new Set([x.amount.currency, y.amount.currency]);
    currencies.delete("unknown");
    return !!x.amount.amount && rounded(x) === rounded(y) && currencies.size < 2;
  };
  const near = (x: Disclosure, y: Disclosure) => Math.abs(day(x) - day(y)) <= 90;
  return corpus.rounds
    .filter(
      (o) =>
        o.id !== r.id &&
        o.companyId === r.companyId &&
        !INACTIVE.has(o.verification) &&
        o.disclosures.some(
          (d) =>
            r.disclosures.some((x) => sameAmount(x, d)) && r.disclosures.some((x) => near(x, d)),
        ),
    )
    .map((o) => `${o.id} has the same amount within 90 days`);
}
