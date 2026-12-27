/**
 * One plain sentence per review card saying exactly what the owner is verifying (workspace "You are
 * verifying" line). Built only from the record itself; it never adds facts, and it is not part of
 * any content hash, so changing the wording never invalidates a decision.
 */
import type {
  Acquisition,
  Agreement,
  Assertion,
  Corpus,
  FinancingRound,
} from "../../src/domain/schema/corpus";
import type { OwnerRecord } from "./records";

type Names = (id: string) => string;

const quote = (s: string) => `“${s}”`;
/** "Kepler" gives "Kepler's"; a name ending in s gives "Kinova's"-style "Names'". */
const poss = (n: string) => (/s$/i.test(n) ? `${n}'` : `${n}'s`);
/** "285000.0" gives "285,000"; "4655725.77" gives "4,655,725.77". */
const num = (v: string) =>
  Number.isFinite(Number(v)) ? Number(v).toLocaleString("en-CA", { maximumFractionDigits: 2 }) : v;

function ofAssertion(a: Assertion, corpus: Corpus, name: Names): string {
  const org = name(a.subjectId);
  const text = String(a.value);
  /** One field of a structured value; undefined when absent. */
  const field = (key: string) => (a.value as Record<string, unknown> | null)?.[key];
  const place = [field("city"), field("region") ?? field("province"), field("country")]
    .filter(Boolean)
    .join(", ");
  switch (a.predicate) {
    case "description":
      return `Check that ${quote(text)} is an accurate one-sentence description of ${org}.`;
    case "legal_name":
      return a.validTo
        ? `Check that ${org} was formerly named ${quote(text)} (until ${a.validTo}).`
        : `Check that ${poss(org)} legal name is ${quote(text)}.`;
    case "registry_id": {
      const id = field("value") ?? "";
      if (field("system") === "cra-bn")
        return `Check that ${id} is ${poss(org)} CRA business number. Approving it lets government rows carrying this number count as ${poss(org)}.`;
      if (field("system") === "corporations-canada")
        return `Check that ${id} is ${poss(org)} federal corporation number (Corporations Canada).`;
      return `Check that ${id} is ${poss(org)} ${field("system")} identifier.`;
    }
    case "hq_location":
      return `Check that ${poss(org)} headquarters is in ${place}.`;
    case "operations_location":
      return field("postalCode")
        ? `Check that ${org} has an address in postal area ${field("postalCode")}${place && ` (${place})`}. Approving it lets government rows with this postal area and a matching name count as ${poss(org)}.`
        : `Check that ${org} operates in ${place}.`;
    case "founded_year":
      return `Check that ${org} was founded in ${text}.`;
    case "classified_as": {
      const label = corpus.taxonomy.find((t) => t.id === a.value)?.label ?? text;
      return `Decide whether ${org} belongs in the CANDEF category ${quote(label)}.`;
    }
    case "eligibility":
      return field("decision") === "included"
        ? `Decide whether ${org} belongs in CANDEF (Canadian headquarters; defence, security, space or dual-use technology). The record says it does.`
        : `Decide whether ${org} should be left out of CANDEF. The record says it should.`;
    case "subsidiary_of":
      return `Check that ${org} is a subsidiary of ${name(text)}.`;
    case "total_raised_as_stated": {
      const money = field("money") as { asStated?: string } | undefined;
      const since = field("since") ? ` since ${field("since")}` : "";
      return `Check that ${org} states it has raised ${quote(money?.asStated ?? "an amount")}${since}.`;
    }
    case "public_listing":
      return `Check that ${org} is listed on ${field("exchange")} under the symbol ${field("ticker")}.`;
    default:
      return `Check this ${a.predicate.replace(/_/g, " ")} fact about ${org}.`;
  }
}

function ofRound(r: FinancingRound, name: Names): string {
  const raw = r.roundLabelAsStated ?? r.stage?.replace(/_/g, " ") ?? "funding";
  const label = /round|offering|deal|financing/i.test(raw) ? raw : `${raw} round`;
  const amounts = r.disclosures.map((d) => `${d.date}: ${d.amount.asStated}`).join("; ");
  const lead = r.participations.find((p) => p.role === "lead")?.reportedName;
  const n = r.participations.length;
  const investors = `${n} named investor${n === 1 ? "" : "s"}${lead ? `, led by ${lead}` : ""}`;
  return `Check ${poss(name(r.companyId))} ${label} (${amounts})${n ? ` and its ${investors}` : ""}.`;
}

function ofAgreement(g: Agreement, name: Names): string {
  const who = (role: Agreement["parties"][number]["role"]) => {
    const p = g.parties.find((x) => x.role === role);
    return p ? name(p.orgId) || p.reportedName : "the other party";
  };
  const stated = g.valueStatements.at(-1)?.money;
  const total = g.disclosureRows.at(-1)?.totalValue ?? stated?.amount;
  const amount = total ? `${stated?.currency ?? g.currency} ${num(total)}` : "an unstated amount";
  if (g.family === "procurement")
    return `Check that ${who("buyer")} awarded ${who("prime")} the contract ${quote(g.title)} (${amount}).`;
  const program = programOf(g);
  return `Check that ${who("funder")} gave ${who("recipient")} ${amount}${program ? ` under ${program}` : ""} (agreement ${quote(g.title)}).`;
}

/** The federal programme a grant was made under, as the dataset names it. */
export const programOf = (g: Agreement) =>
  g.externalIds.find((x) => x.system === "tbs-grants:program")?.value;

function ofAcquisition(q: Acquisition, name: Names): string {
  const last = q.history.at(-1);
  return `Check that ${name(q.acquirerId)} acquired ${name(q.targetId)}${last ? ` (${last.state.replace(/_/g, " ")} ${last.date})` : ""}.`;
}

/** The sentence for one review unit. */
export function summaryOf({ kind, record }: OwnerRecord, corpus: Corpus, name: Names): string {
  switch (kind) {
    case "assertion":
      return ofAssertion(record, corpus, name);
    case "round":
      return ofRound(record, name);
    case "agreement":
      return ofAgreement(record, name);
    case "acquisition":
      return ofAcquisition(record, name);
  }
}
