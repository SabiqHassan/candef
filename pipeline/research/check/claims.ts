/**
 * A record as the claims an outside fact-checker is asked about, each with its sources as links.
 *
 * `claimCode` binds a claim to the content of its record: the code is part of the ID the checker has
 * to copy into the answer, so an answer about an older version of the record matches nothing.
 */
import type { Corpus, Evidence, Money } from "../../../src/domain/schema/corpus";
import { sha256 } from "../../compile/hash";

export interface Claim {
  recordId: string;
  orgId: string;
  text: string;
  evidence: Evidence[];
}

/** `recordHash` is the review unit's hash (decisions.ts), which covers all of a round. */
export const claimCode = (recordHash: string, text: string) =>
  sha256(`${recordHash}\n${text}`).slice(0, 8);

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Address of a row in the open.canada.ca search, or of a search for it when its department is unknown. */
const rowUrl = (dataset: string, owner: string | undefined, row: string, suffix = "") =>
  `https://search.open.canada.ca/${dataset}/${owner ? `record/${owner}%2C${row}${suffix}` : `?search_text=${row}`}`;

/**
 * Describes an evidence item as a citation with a link a person can open. `rowOwners` names the
 * department of contract rows that no agreement record covers ("reference|procurement ID").
 */
export function citer(corpus: Corpus, rowOwners: Record<string, string | undefined> = {}) {
  const sources = new Map(corpus.sources.map((s) => [s.id, s]));
  // Department code of each government body, then of each reference prefix ("172" -> "nrc-cnrc").
  const ownerOf = new Map<string, string>();
  for (const a of corpus.assertions) {
    const v = a.value as { system?: string; value?: string } | null;
    if (a.predicate === "registry_id" && v?.system === "tbs-owner-org" && v.value)
      ownerOf.set(a.subjectId, v.value);
  }
  const prefixOwner = new Map<string, string>();
  const contractOwner = new Map<string, string>();
  for (const a of corpus.agreements) {
    const owner = a.parties
      .filter((p) => p.role === "funder" || p.role === "buyer")
      .map((p) => ownerOf.get(p.orgId))
      .find(Boolean);
    if (!owner) continue;
    for (const e of a.externalIds) {
      if (e.system === "tbs-grants:ref_number") prefixOwner.set(e.value.split("-")[0]!, owner);
      if (e.system === "tbs-contracts:reference_number") contractOwner.set(e.value, owner);
    }
  }

  /** `row`: the link opens one row of a dataset. */
  return (e: Evidence): { text: string; url: string; where: string; row?: true } => {
    const s = sources.get(e.sourceId);
    if (!s) return { text: "(source record missing)", url: "", where: "" };
    const field = (pattern: RegExp) => pattern.exec(e.locator)?.[1];
    const contract = field(/reference_number=([^;\s]+)/);
    if (contract) {
      const procurement = decode(field(/procurement_id=([^;\s(]+)/) ?? "");
      const owner =
        field(/owner_org=([a-z-]+)/) ??
        rowOwners[`${contract}|${procurement}`] ??
        contractOwner.get(contract);
      const id = procurement && `, procurement ID ${procurement}`;
      return {
        text: `Government of Canada contracts dataset, row ${contract}${id}`,
        url: rowUrl("contracts", owner, contract),
        where: "",
        row: true,
      };
    }
    const grant = field(/ref_number=([^;\s]+)/);
    if (grant) {
      const owner = prefixOwner.get(grant.split("-")[0]!);
      const amendment = field(/amendment_number=(\d+)/);
      const version = amendment ? `, amendment ${amendment}` : "";
      return {
        text: `Government of Canada grants dataset, row ${grant}${version}`,
        url: rowUrl("grants", owner, grant, "%2Ccurrent"),
        where: "",
        row: true,
      };
    }
    const corporation = field(/^corporation_number=(\d+)/);
    if (corporation)
      return {
        text: `Corporations Canada, corporation ${corporation}`,
        url: `https://ised-isde.canada.ca/cc/lgcy/fdrlCrpDtls.html?corpId=${corporation}`,
        where: ` [our copy: federal corporations file of 2026-10-16; where: ${e.locator}]`,
        row: true,
      };
    return {
      text: `${s.publisher}, "${s.title}"`,
      url: s.url,
      where: ` [where: ${decode(e.locator)}]`,
    };
  };
}

function money({ amount, currency, disclosure, asStated }: Money): string {
  if (amount === null) return `amount ${disclosure}`;
  const unit = currency === "unknown" ? "(currency not stated)" : currency;
  const kind = disclosure === "disclosed" ? "" : ` (${disclosure})`;
  return `${amount} ${unit}${kind}${asStated ? `, written in the source as "${asStated}"` : ""}`;
}

/** Every claim in the corpus: facts, rounds with their amounts and investors, agreements, acquisitions. */
export function claimsOf(corpus: Corpus): Claim[] {
  const orgs = new Map(corpus.organizations.map((o) => [o.id, o]));
  const taxonomy = new Map(corpus.taxonomy.map((t) => [t.id, t]));
  const nameOf = (id: string) => orgs.get(id)?.name ?? id;
  const show = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    if (Array.isArray(v)) return v.map(show).filter(Boolean).join(", ");
    if (typeof v === "string") {
      const t = taxonomy.get(v);
      return t ? `${t.label} (meaning: ${t.definition})` : nameOf(v);
    }
    if (typeof v !== "object") return String(v as number | boolean);
    if ("disclosure" in v && "asStated" in v) return money(v as Money);
    return Object.entries(v)
      .map(([k, x]) => [k, show(x)] as const)
      .filter(([, shown]) => shown)
      .map(([k, shown]) => `${k}: ${shown}`)
      .join("; ");
  };

  const claims: Claim[] = [];
  const add = (recordId: string, orgId: string, text: string, evidence: Evidence[]) =>
    claims.push({ recordId, orgId, text: text.replace(/\s+/g, " "), evidence });

  for (const a of corpus.assertions) {
    const kind = a.epistemic === "analyst_interpretation" ? "JUDGEMENT" : "FACT";
    const dates = Object.entries({ from: a.validFrom, to: a.validTo, "as of": a.asOf })
      .flatMap(([word, date]) => (date ? `${word} ${date}` : []))
      .join(", ");
    const text = `${kind} | ${a.predicate} | ${show(a.value)}${dates && ` | ${dates}`}`;
    add(a.id, a.subjectId, text, a.evidence);
  }
  for (const r of corpus.rounds) {
    const label = `"${r.roundLabelAsStated ?? "round with no label"}"`;
    add(
      r.id,
      r.companyId,
      `ROUND | ${label} | state: ${r.eventState} | stage: ${r.stage ?? "not stated"} | instrument: ${r.instrument} | proceeds: ${r.proceeds} | investor list: ${r.participantsCompleteness}`,
      r.evidence,
    );
    for (const d of r.disclosures) {
      const text = `ROUND AMOUNT | ${label} | ${d.date} | ${money(d.amount)} | close: ${d.kind} | basis: ${d.amountBasis}`;
      add(r.id, r.companyId, text, d.evidence.length ? d.evidence : r.evidence);
    }
    for (const p of r.participations) {
      const text = `INVESTOR | ${label} (${r.disclosures[0]?.date ?? "no date"}) | ${p.reportedName} | role: ${p.role} | linked to our record "${nameOf(p.investorId)}"`;
      add(r.id, r.companyId, text, p.evidence.length ? p.evidence : r.evidence);
    }
  }
  for (const a of corpus.agreements) {
    const company = a.parties.find((p) => orgs.get(p.orgId)?.kind === "company");
    const stated = (v: string | null) => v ?? "not stated";
    const rows = a.disclosureRows.map(
      (d) =>
        `${d.reportingPeriod}: original ${stated(d.originalValue)}, change ${stated(d.amendmentValue)}, total ${stated(d.totalValue)}, ends ${stated(d.endOnAsStated)}`,
    );
    const values = a.valueStatements.map(
      (v) => `stated value ${money(v.money)} (${v.basis.stage})`,
    );
    add(
      a.id,
      (company ?? a.parties[0]!).orgId,
      `AGREEMENT | ${a.type} | "${a.title}" | ${a.parties.map((p) => `${p.role}: ${p.reportedName}`).join("; ")} | starts ${stated(a.startOn)} | ${a.currency} | ${[...rows, ...values].join(" / ")}${a.repayability ? ` | repayable: ${a.repayability}` : ""} | ids: ${a.externalIds.map((e) => e.value).join(", ")}`,
      [...a.evidence, ...a.valueStatements.flatMap((v) => v.evidence)],
    );
  }
  for (const a of corpus.acquisitions) {
    const reported = show(a.reportedConsideration);
    add(
      a.id,
      a.targetId,
      `ACQUISITION | ${nameOf(a.acquirerId)} acquired ${nameOf(a.targetId)} | ${a.history.map((h) => `${h.state} ${h.date}`).join(", ")} | ${money(a.consideration)}${reported && ` | also reported: ${reported}`}`,
      a.evidence,
    );
  }
  return claims;
}
