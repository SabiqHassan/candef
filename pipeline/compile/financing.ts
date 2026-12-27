/**
 * Financing resolution (DATA_SCHEMA §8, P-19).
 *
 * - Successive closes / extensions / revisions of one round are never added together when a
 *   cumulative round total exists; the latest cumulative total wins.
 * - Incremental tranches are summed only when every tranche is disclosed in one currency and no
 *   cumulative total exists.
 * - Mixed or unknown bases resolve to "unclear" and are excluded from totals.
 * - A firm and its fund are one economic investor (roll-up by `investorId`).
 */
import { dedupe } from "../../src/domain/claims";
import { latestBy, pick } from "../../src/domain/collections";
import type { Disclosure, FinancingRound, Source } from "../../src/domain/schema/corpus";
import type { MoneyTotal, RoundView } from "../../src/domain/schema/snapshot";
import { toCitations } from "./citations";
import { hasValidReview } from "./hash";

const add = (a: string, b: string) => {
  const sum = Number(a) + Number(b);
  return sum.toFixed(Number.isInteger(sum) ? 0 : 2);
};

/** "Approximately $402.5M" is a stated amount: it is shown with its "≈" mark, never as undisclosed. */
const isStated = ({ amount }: Disclosure) =>
  ["disclosed", "approximate"].includes(amount.disclosure) && amount.amount !== null;

export function resolveRoundAmount(disclosures: Disclosure[]): RoundView["resolved"] {
  const unresolved = (status: "unclear" | "undisclosed", note: string) => ({
    status,
    money: null,
    note,
  });
  if (!disclosures.length) return unresolved("undisclosed", "No verified amount");
  const stated = disclosures.filter(isStated).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!stated.length) return unresolved("undisclosed", "Amount not disclosed");

  const withBasis = (basis: Disclosure["amountBasis"]) =>
    stated.filter((d) => d.amountBasis === basis);
  const tranches = withBasis("incremental");
  const total = withBasis("cumulative_round_total").at(-1)?.amount;
  if (total) {
    const added = tranches
      .filter((d) => d.amount.currency === total.currency)
      .reduce((s, d) => s + Number(d.amount.amount), 0);
    if (added > Number(total.amount) * 1.01)
      return unresolved("unclear", "Sources inconsistent: tranches exceed the stated round total");
    return {
      status: "resolved",
      money: total,
      note: tranches.length ? "Latest stated round total (tranches not added)" : null,
    };
  }
  if (withBasis("unknown").length)
    return unresolved("unclear", "Amount basis unclear (possible extension); excluded from totals");
  const { currency } = tranches[0]!.amount;
  if (
    currency === "unknown" ||
    stated.length < disclosures.length ||
    tranches.some((d) => d.amount.currency !== currency)
  )
    return unresolved("unclear", "Tranches in mixed currencies or partly undisclosed");
  return {
    status: "resolved",
    money: {
      amount: tranches.reduce((s, d) => add(s, d.amount.amount!), "0"),
      currency,
      disclosure: tranches.some((d) => d.amount.disclosure === "approximate")
        ? "approximate"
        : "disclosed",
      asStated: `sum of ${tranches.length} disclosed tranches`,
    },
    note: tranches.length > 1 ? "Sum of separately disclosed tranches" : null,
  };
}

/** A round that is not verified becomes a bare placeholder: that something was reported, no content. */
export function buildRoundView(round: FinancingRound, sources: Map<string, Source>): RoundView {
  const verified = hasValidReview("round", round);
  const evidence = verified ? round.evidence : [];
  // Money never rests on anonymous sourcing (P-18).
  const disclosures = round.disclosures.filter(
    (d) =>
      verified &&
      hasValidReview("disclosure", d) &&
      d.evidence.every((e) => sources.get(e.sourceId)?.sourceBasis !== "anonymous_sources"),
  );
  const published = new Set(disclosures.map((d) => d.id));
  const cited = [...evidence, ...disclosures.flatMap((d) => d.evidence)];
  return {
    ...pick(round, "id", "companyId"),
    label: verified ? round.roundLabelAsStated : null,
    stage: verified ? round.stage : null,
    date: latestBy(disclosures, (d) => d.date)?.date ?? null,
    ...pick(round, "eventState", "instrument", "proceeds"),
    resolved: verified
      ? resolveRoundAmount(disclosures)
      : { status: "unclear", money: null, note: "Reported round; not yet verified" },
    disclosures: disclosures.map((d) => ({
      ...pick(d, "id", "date", "kind", "amount", "amountBasis", "amountNature"),
      citations: toCitations(d.evidence),
    })),
    participants: (verified ? rollUpParticipants(round) : []).map((p) => ({
      ...p,
      // A tranche link survives only if that disclosure is itself published.
      disclosureIds: p.disclosureIds!.filter((id) => published.has(id)),
    })),
    ...pick(round, "participantsCompleteness", "verification", "epistemic"),
    sourceIds: [...new Set(cited.map((e) => e.sourceId))],
    citations: toCitations(evidence),
  };
}

const ROLES = ["lead", "co_lead", "participant", "unknown"];

/** One entry per economic investor; a fund is shown as the vehicle, never as a second investor. */
export function rollUpParticipants(round: FinancingRound): RoundView["participants"] {
  const byInvestor = new Map<string, RoundView["participants"][number]>();
  for (const p of round.participations) {
    if (!hasValidReview("participation", p)) continue;
    const known = byInvestor.get(p.investorId);
    const shown = known && ROLES.indexOf(known.role) <= ROLES.indexOf(p.role) ? known : p;
    byInvestor.set(p.investorId, {
      investorId: p.investorId,
      vehicleId: shown.vehicleId ?? known?.vehicleId ?? null,
      role: shown.role,
      reportedName: shown.reportedName,
      // A firm and its fund are one investor: their evidence is combined under that investor.
      citations: dedupe([...(known?.citations ?? []), ...toCitations(p.evidence)]),
      disclosureIds: [...new Set([...(known?.disclosureIds ?? []), ...p.disclosureIds])],
    });
  }
  return [...byInvestor.values()];
}

/** A round adds to the totals only with verified primary proceeds, a known currency and an amount. */
export function countsTowardTotal(r: RoundView): boolean {
  const { status, money } = r.resolved;
  return (
    r.verification === "verified" &&
    r.proceeds === "primary" &&
    status === "resolved" &&
    money?.currency !== "unknown" &&
    typeof money?.amount === "string"
  );
}

export function totalsByCurrency(rounds: RoundView[]): MoneyTotal[] {
  const totals = new Map<string, MoneyTotal>();
  for (const r of rounds.filter(countsTowardTotal)) {
    const { currency, amount, disclosure } = r.resolved.money!;
    const total = totals.get(currency) ?? { currency, amount: "0" };
    total.amount = add(total.amount, amount!);
    if (disclosure === "approximate") total.approximate = true;
    totals.set(currency, total);
  }
  return [...totals.values()].sort((a, b) => Number(b.amount) - Number(a.amount));
}
