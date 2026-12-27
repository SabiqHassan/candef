/**
 * Exports the lead index to the static files the site's lead search reads
 * (`public/data/<dataset>/leads.json` and the file it names, src/domain/leads/packed.ts).
 *
 * Real data: the tier-A leads from `research-cache/grant-ask/index/search.jsonl` (the index built
 * by `npm run grant-ask -- index`). Demo data: siteDemo.ts. Neither touches `research/`.
 */
import { createHash } from "node:crypto";
import type { LeadTier } from "../../../../src/domain/leads/query";
import { PAGE_LEADS, packLeads, type LeadsStart } from "../../../../src/domain/leads/packed";
import { normProvince, rankLeads, type LeadLine } from "../../../../src/domain/leads/search";
import { LeadsFileSchema, type LeadsFile } from "../../../../src/domain/leads/siteData";
import { LEADS_FILE_VERSION, LEADS_LABEL } from "../../../../src/domain/leads/siteTypes";
import { PROVINCES } from "../../../../src/domain/provinces";
import type { LeadRow } from "./leadIndex";
import { lineTagIds } from "./tags";

/** JSON without letters outside ASCII: a browser decodes the few megabytes twice as fast. */
const asciiJson = (value: object) =>
  JSON.stringify(value).replace(
    /[^ -~]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** The files to write, by name, `<name>.json` last. */
export function siteFiles(file: LeadsFile, name = "leads"): [name: string, text: string][] {
  const query = { tiers: file.meta.tiers, limit: PAGE_LEADS };
  const ranked = rankLeads(file.leads, query, (line) => line.tags).map(({ d }) => d);
  const first = new Set(ranked.slice(0, PAGE_LEADS));
  const others = file.leads.filter((lead) => !first.has(lead));
  const text = asciiJson(packLeads(others));
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 16);
  const rest = others.length ? `${name}-rest.${hash}.json` : null;
  const start: LeadsStart = { ...file, leads: packLeads([...first]), rest };
  return [...(rest ? [[rest, text] as [string, string]] : []), [`${name}.json`, asciiJson(start)]];
}

const PROVINCE_CODES = new Set<string>(PROVINCES.map(([code]) => code));
const MAX_LINES = 10;
const trim = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** The site's lead data. Checked against its schema, which also drops fields the site does not use. */
export const leadsFile = (
  leads: object[],
  meta: Pick<LeadsFile["meta"], "dataDate" | "generatedAt" | "tiers" | "isDemo">,
): LeadsFile =>
  LeadsFileSchema.parse({
    format: "candef-leads",
    version: LEADS_FILE_VERSION,
    label: LEADS_LABEL,
    meta: {
      ...meta,
      count: leads.length,
      sources: [
        "Treasury Board of Canada Secretariat, Proactive Disclosure: Grants and Contributions",
        "Treasury Board of Canada Secretariat, Proactive Disclosure: Contracts over $10,000",
      ],
      licence: "Open Government Licence – Canada",
    },
    leads,
  });

/** One index row as a site lead: the stored rows trimmed, provinces as codes, tags per row. */
const siteLead = (d: LeadRow & { lines: LeadLine[] }) => ({
  ...d,
  otherNames: d.otherNames.slice(0, 3),
  cities: [...new Set(d.cities)].slice(0, 3),
  provinces: [...new Set(d.provinces.map(normProvince).filter((p) => PROVINCE_CODES.has(p)))],
  reason: trim(d.reason, 220),
  tierEvidence: d.tierEvidence.filter((e) => e.line === null || e.line < MAX_LINES),
  lines: d.lines.slice(0, MAX_LINES).map((l) => ({
    ...l,
    title: trim(l.title, 140),
    description: trim(l.description, 200),
    value: Math.round(l.value),
    tags: lineTagIds(l),
  })),
});

export const buildLeadsFile = (
  docs: (LeadRow & { lines: LeadLine[] })[],
  opts: { dataDate: string; tiers: LeadTier[]; isDemo: boolean },
): LeadsFile =>
  leadsFile(
    docs
      .filter((d) => (opts.tiers as string[]).includes(d.tier))
      // Stable order: by key, so the same index always writes the same file.
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map(siteLead),
    { ...opts, generatedAt: new Date().toISOString() },
  );
