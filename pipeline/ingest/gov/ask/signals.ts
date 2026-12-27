/**
 * The safety net of the triage stage ("never subtract", owner decision 2026-10-18). The AI judge
 * may add a company to the lead list; it may never remove one that carries a structured defence
 * signal or that CANDEF already tracks. A company the judge calls "no" but that has a signal here
 * stays in the list, marked as kept by the safety net, so a bad judgement cannot lose it.
 *
 * Signals are facts in the government rows (a National Defence contract, a defence-programme
 * grant, space-agency funding) or membership of CANDEF's own corpus. They are leads, not evidence.
 */
import type { CompanyProfile } from "./profiles";

/** Nine-digit business number roots of organizations already in research/. */
export type KnownNumbers = ReadonlySet<string>;

/** Programme names that identify a defence or security programme (not a bare "space" word). */
export const DEFENCE_PROGRAMME_NAMES =
  /innovation for defence|\bideas\b|\bdiana\b|\brdii\b|regional defence investment|strategic aerospace and defence|\bsadi\b|defence industrial|canadian armed forces|national defence/i;

export const isKnown = (p: CompanyProfile, known?: KnownNumbers): boolean =>
  !!known?.has(p.businessNumber ?? "");

/**
 * Signals strong enough that a judge's "no" must not remove the company. Any National Defence
 * contract counts, however small: finding small companies is a goal of the tool and a size floor
 * would hide them (owner decision 2026-10-18).
 */
export function safetyNetSignals(p: CompanyProfile, known?: KnownNumbers): string[] {
  const programmes = new Set(
    p.lines.map((l) => l.programme).filter((name) => DEFENCE_PROGRAMME_NAMES.test(name)),
  );
  return [
    isKnown(p, known) && "already a CANDEF organization",
    p.dndContractValue > 0 && "National Defence contract",
    p.lines.some((l) => l.ownerOrg === "dnd-mdn" && l.kind === "grant") &&
      "National Defence grant or contribution",
    ...[...programmes].slice(0, 2).map((name) => `defence programme: ${name}`),
    p.lines.some((l) => l.ownerOrg === "csa-asc") && "Canadian Space Agency funding",
  ].filter((signal) => signal !== false);
}
