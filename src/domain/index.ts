/**
 * Snapshot indexes and analytical selectors used across the UI. Pure functions over the snapshot;
 * nothing here invents data.
 */
import { append, groupBy } from "./collections";
import type { AgreementView, OrgView, RoundView, Snapshot } from "./schema/snapshot";
import { parseQuery, scoreOrg } from "./search";

export { parseQuery, scoreOrg } from "./search";

export interface SnapshotIndex {
  snap: Snapshot;
  org: Map<string, OrgView>;
  bySlug: Map<string, OrgView>;
  companies: OrgView[];
  roundsByCompany: Map<string, RoundView[]>;
  agreementsByOrg: Map<string, AgreementView[]>;
  /** investor → set of portfolio company ids (verified rounds only). */
  portfolio: Map<string, Set<string>>;
  sectors: { id: string; label: string }[];
  provinces: string[];
}

/** Name order that reads naturally: "Unit 2" before "Unit 10", case and accents ignored. */
export const compareNames: (a: string, b: string) => number = new Intl.Collator("en-CA", {
  numeric: true,
  sensitivity: "base",
}).compare;

export function indexSnapshot(snap: Snapshot): SnapshotIndex {
  const companies = snap.organizations
    .filter((o) => o.scope === "universe")
    .sort((a, b) => compareNames(a.name, b.name));
  const roundsByCompany = groupBy(snap.rounds, (r) => r.companyId);
  for (const rounds of roundsByCompany.values())
    rounds.sort((a, b) => ((a.date ?? "") < (b.date ?? "") ? 1 : -1));
  const portfolio = new Map<string, Set<string>>();
  for (const { companyId, participants } of snap.rounds.filter(
    (r) => r.verification === "verified",
  ))
    for (const { investorId } of participants)
      portfolio.set(investorId, (portfolio.get(investorId) ?? new Set()).add(companyId));
  const agreementsByOrg = new Map<string, AgreementView[]>();
  for (const g of snap.agreements)
    for (const id of new Set(g.parties.map((p) => p.orgId))) append(agreementsByOrg, id, g);
  const provinces = companies.flatMap((c) => c.hq.value?.province || []);
  return {
    snap,
    org: new Map(snap.organizations.map((o) => [o.id, o])),
    bySlug: new Map(snap.organizations.map((o) => [o.slug, o])),
    companies,
    roundsByCompany,
    agreementsByOrg,
    portfolio,
    sectors: snap.taxonomy
      .filter((t) => t.parentId === null)
      .map(({ id, label }) => ({ id, label })),
    provinces: [...new Set(provinces)].sort(),
  };
}

/** Co-investors ranked by number of shared portfolio companies (Capital lens analysis). */
export function coInvestors(ix: SnapshotIndex, investorId: string) {
  const mine = ix.portfolio.get(investorId);
  return [...ix.portfolio]
    .filter(([id]) => id !== investorId)
    .map(([id, theirs]) => ({ id, companyIds: [...theirs].filter((c) => mine?.has(c)) }))
    .filter((other) => other.companyIds.length)
    .sort((a, b) => b.companyIds.length - a.companyIds.length);
}

/** Sector exposure of an institution's related companies. */
export function sectorExposure(ix: SnapshotIndex, companyIds: Iterable<string>) {
  const sectors = [...companyIds].flatMap((id) => ix.org.get(id)?.segment.value?.sectorLabel || []);
  return [...groupBy(sectors, (label) => label)]
    .map(([label, { length: n }]) => ({ label, n, share: n / sectors.length }))
    .sort((a, b) => b.n - a.n);
}

export type MarketFilter = "" | "public" | "private";

export interface CompanyFilters {
  q: string;
  sector: string;
  province: string;
  stage: string;
  market: MarketFilter;
}

export const emptyFilters: CompanyFilters = {
  q: "",
  sector: "",
  province: "",
  stage: "",
  market: "",
};

/** Filtered companies; with a search text, best match first (ties stay in name order). */
export function filterCompanies(ix: SnapshotIndex, f: CompanyFilters): OrgView[] {
  const query = parseQuery(f.q);
  const latestStage = (c: OrgView) =>
    ix.roundsByCompany.get(c.id)?.find((r) => r.verification === "verified")?.stage;
  return ix.companies
    .filter(
      (c) =>
        (!f.sector || c.segment.value?.sectorId === f.sector) &&
        (!f.province || c.hq.value?.province === f.province) &&
        (!f.market || c.marketStatus === f.market) &&
        (!f.stage || latestStage(c) === f.stage),
    )
    .map((company) => ({ company, score: scoreOrg(company, query) }))
    .filter(({ score }) => score)
    .sort((a, b) => b.score - a.score)
    .map(({ company }) => company);
}

const INSTITUTION_LABEL: Partial<Record<OrgView["kind"], string>> = {
  investor_firm: "Investment firm",
  fund: "Fund",
  government_body: "Government body",
  research_institution: "Research institution",
  corporate: "Corporation",
};

export const institutionLabel = (o: OrgView): string => INSTITUTION_LABEL[o.kind] ?? "Organization";
