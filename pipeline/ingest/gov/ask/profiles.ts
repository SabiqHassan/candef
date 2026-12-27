/**
 * Company profiles for the grant-ask tool: one profile per company, built from the Treasury Board
 * grants file and the contracts file. Plain bookkeeping, no judgement and no topic filter: every
 * for-profit recipient and every contract vendor becomes a profile, so nothing is hidden from the
 * triage stage by a keyword.
 *
 * Identity (the project's rule): grant rows group by business number root, else by normalized name
 * and postal area; a contract attaches to a grant company only by exact normalized name plus the
 * same three-character postal area, and to the one with a business number when several fit. A
 * contract that fits no grant company, or several equally well (counted as ambiguous), goes to a
 * contract-only profile.
 *
 * Both files repeat an agreement each time it is amended, with its new total. Only the newest row of
 * each counts. A contract is one department's procurement number, across every vendor spelling and
 * postal code, so it is never counted in two profiles.
 *
 * Leads only: nothing here writes under research/.
 */
import type { LeadLine } from "../../../../src/domain/leads/search";
import { businessNumberRoot, nameKey, postalFsa } from "../../../research/names";

/** Lines kept per company: defence rows first, then the newest. */
const MAX_LINES = 12;
const DEFENCE_PROGRAMME =
  /defen[cs]e|ideas\b|diana|\brdii\b|strategic aerospace|\bsadi\b|space|aerospace/i;
/** National Defence and the Canadian Space Agency. */
export const DEFENCE_DEPARTMENTS = new Set(["dnd-mdn", "csa-asc"]);

type Row = Record<string, string | undefined>;
const text = (s: string | undefined) => (s ?? "").trim();
/** The English half of a bilingual "English | French" cell. */
const first = (s: string | undefined) => (s ?? "").split("|")[0]!.trim();
const num = (s: string | undefined) => Number((s ?? "").replace(/[^0-9.-]/g, "")) || 0;

const toLine = (
  kind: LeadLine["kind"],
  r: Row,
  date: string | undefined,
  value: string | undefined,
  ref: string,
): LeadLine => ({
  kind,
  date: date ?? "",
  department: first(r.owner_org_title),
  ownerOrg: text(r.owner_org),
  programme: first(r.prog_name_en),
  title: text(r.agreement_title_en),
  description: text(r.description_en),
  value: num(value),
  ref,
});

function mostInformative(lines: LeadLine[]): LeadLine[] {
  const weight = (l: LeadLine) => {
    const defence =
      DEFENCE_DEPARTMENTS.has(l.ownerOrg) || DEFENCE_PROGRAMME.test(`${l.programme} ${l.title}`);
    return (defence ? 1_000_000_000 : 0) + (Date.parse(l.date) || 0) / 1000;
  };
  return lines
    .map((l) => ({ l, weight: weight(l) }))
    .sort((x, y) => y.weight - x.weight)
    .slice(0, MAX_LINES)
    .map(({ l }) => l);
}

/** One contract, as its newest row states it. */
interface Contract {
  /** Sorts rows from the first disclosure to the newest amendment. */
  order: string;
  line: LeadLine;
  firstDate: string;
  lastDate: string;
  /** The newest vendor, and the profile that fits it best. */
  vendor: string;
  names: string[];
  area: string;
  profile: string;
  fit: "grant company" | "name and area" | "name only";
}
const FIT = { "grant company": 2, "name and area": 1, "name only": 0 };

const newCompany = (key: string) => ({
  key,
  names: new Set<string>(),
  businessNumber: null as string | null,
  cities: new Set<string>(),
  provinces: new Set<string>(),
  areas: new Set<string>(),
  /** The latest amendment of each agreement. */
  grants: new Map<string, LeadLine>(),
  contracts: [] as Contract[],
});
type Company = ReturnType<typeof newCompany>;

const sum = (lines: { value: number }[]) => lines.reduce((s, l) => s + l.value, 0);

function toProfile(c: Company) {
  const grants = [...c.grants.values()];
  const contracts = c.contracts.map((held) => held.line);
  const dates = [
    ...grants.map((l) => l.date),
    ...c.contracts.flatMap((held) => [held.firstDate, held.lastDate]),
  ]
    .filter(Boolean)
    .sort();
  const names = [...c.names].sort((x, y) => x.length - y.length);
  return {
    key: c.key,
    name: names[0]!,
    otherNames: names.slice(1, 4),
    businessNumber: c.businessNumber,
    cities: [...c.cities].slice(0, 3),
    provinces: [...c.provinces].slice(0, 2),
    areas: [...c.areas].slice(0, 3),
    grantCount: grants.length,
    contractCount: contracts.length,
    grantValue: Math.round(sum(grants)),
    contractValue: Math.round(sum(contracts)),
    /** Total of all National Defence contracts, before any line cap. */
    dndContractValue: Math.round(sum(contracts.filter((l) => l.ownerOrg === "dnd-mdn"))),
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
    lines: mostInformative([...grants, ...contracts]),
  };
}
export type CompanyProfile = ReturnType<typeof toProfile>;

/** Counts, totals and dates of a company whose rows are all given (demo and test companies). */
export function rowTotals(lines: Pick<LeadLine, "kind" | "date" | "ownerOrg" | "value">[]) {
  const grants = lines.filter((l) => l.kind === "grant");
  const contracts = lines.filter((l) => l.kind === "contract");
  const dates = lines.map((l) => l.date).sort();
  return {
    grantCount: grants.length,
    contractCount: contracts.length,
    grantValue: sum(grants),
    contractValue: sum(contracts),
    dndContractValue: sum(contracts.filter((l) => l.ownerOrg === "dnd-mdn")),
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
  };
}

/** Two rows of one contract: the newest one's facts, under the profile that fits its vendor best. */
function merge(a: Contract, b: Contract): Contract {
  const [older, newer] = a.order <= b.order ? [a, b] : [b, a];
  const dates = [a.firstDate, b.firstDate, a.lastDate, b.lastDate].filter(Boolean).sort();
  const merged = { ...newer, firstDate: dates[0] ?? "", lastDate: dates.at(-1) ?? "" };
  if (older.vendor !== newer.vendor) return merged;
  const { profile, area, fit } = FIT[older.fit] > FIT[newer.fit] ? older : newer;
  return { ...merged, profile, area, fit, names: [...new Set([...older.names, ...newer.names])] };
}

export class ProfileBuilder {
  readonly stats = {
    grantRows: 0,
    skippedNotCompany: 0,
    contractRows: 0,
    contractsLinked: 0,
    contractsAmbiguous: 0,
    contractOnlyCompanies: 0,
  };
  private readonly companies = new Map<string, Company>();
  /** Keys of the grant companies per normalized name and postal area. */
  private grantees: Map<string, Set<string>> | null = null;
  private readonly contracts = new Map<string, Contract>();

  private company(key: string): Company {
    let c = this.companies.get(key);
    if (!c) this.companies.set(key, (c = newCompany(key)));
    return c;
  }

  /** One row of grants.csv. Individuals (recipient_type other than F) are skipped entirely. */
  addGrant(r: Row): void {
    this.stats.grantRows++;
    if (text(r.recipient_type) !== "F") {
      this.stats.skippedNotCompany++;
      return;
    }
    const name = first(r.recipient_legal_name);
    if (!name) return;
    const bn = businessNumberRoot(first(r.recipient_business_number));
    const city = first(r.recipient_city);
    const province = first(r.recipient_province);
    const area = postalFsa(first(r.recipient_postal_code));
    const c = this.company(bn ? `bn:${bn}` : `n:${nameKey(name)}|${nameKey(city)}`);
    c.businessNumber = bn;
    c.names.add(name);
    if (city) c.cities.add(city);
    if (province) c.provinces.add(province);
    if (area) c.areas.add(area);
    const ref = `${r.ref_number ?? ""}#${r.amendment_number ?? "0"}`;
    const [agreement, amendment] = ref.split("#");
    const held = c.grants.get(agreement!);
    if (!held || Number(amendment) >= Number(held.ref.split("#")[1]))
      c.grants.set(agreement!, toLine("grant", r, r.agreement_start_date, r.agreement_value, ref));
  }

  private indexGrantees() {
    const index = new Map<string, Set<string>>();
    for (const c of this.companies.values())
      for (const name of c.names)
        for (const area of c.areas) {
          const k = `${nameKey(name)}|${area}`;
          index.set(k, (index.get(k) ?? new Set()).add(c.key));
        }
    return index;
  }

  /** One row of contracts.csv. Call after every grant row has been added. */
  addContract(r: Row): void {
    this.stats.contractRows++;
    this.grantees ??= this.indexGrantees();
    const name = first(r.vendor_name);
    if (!name) return;
    const vendor = nameKey(name);
    const area = postalFsa(first(r.vendor_postal_code)) ?? "";
    const matches = [...(this.grantees.get(`${vendor}|${area}`) ?? [])];
    const registered = matches.filter((key) => this.companies.get(key)!.businessNumber);
    const grantee = [matches, registered].find((fits) => fits.length === 1)?.[0];
    if (grantee) this.stats.contractsLinked++;
    else if (matches.length) this.stats.contractsAmbiguous++;

    const ref = r.reference_number ?? "";
    const line = toLine("contract", r, r.contract_date, r.contract_value, ref);
    const number = text(r.procurement_id);
    // Without a number, only rows that say the same thing are the same contract.
    const id = number
      ? `${line.ownerOrg}|${number}`
      : [vendor, area, line.date, line.value, line.description, line.ownerOrg].join("|");
    // Rows from before 2016 have no reporting period, but their reference names it.
    const period = text(r.reporting_period) || (/\d{4}-\d{4}-Q\d/.exec(ref)?.[0] ?? "");
    const row: Contract = {
      order: `${period}|${line.date}|${ref}`,
      line,
      firstDate: line.date,
      lastDate: line.date,
      vendor,
      names: [name],
      area,
      profile: grantee ?? `n:${vendor}|${area}`,
      fit: grantee ? "grant company" : area ? "name and area" : "name only",
    };
    const held = this.contracts.get(id);
    this.contracts.set(id, held ? merge(held, row) : row);
  }

  finish(): CompanyProfile[] {
    for (const held of this.contracts.values()) {
      if (!this.companies.has(held.profile)) this.stats.contractOnlyCompanies++;
      const c = this.company(held.profile);
      held.names.forEach((name) => c.names.add(name));
      if (held.area) c.areas.add(held.area);
      c.contracts.push(held);
    }
    return [...this.companies.values()].map(toProfile).sort((x, y) => (x.key < y.key ? -1 : 1));
  }
}
