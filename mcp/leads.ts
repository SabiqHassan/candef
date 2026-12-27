/**
 * CANDEF's lead search as an MCP server, so any MCP-compatible AI app can use it. It reads the data
 * file the public site uses and ranks with the site's own code, so both give the same answers.
 * Read-only, and it needs no key. Leads are UNVERIFIED lines from public government data.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { unpackLeads, type LeadsStart, type PackedLeads } from "../src/domain/leads/packed";
import { SearchQuery } from "../src/domain/leads/query";
import { rankLeads } from "../src/domain/leads/search";
import type { LeadsFile, SiteLead } from "../src/domain/leads/siteData";
import { LEADS_FILE_VERSION, recordUrl, ruleText } from "../src/domain/leads/siteTypes";

const MAX_RESULTS = 25;
const ROWS_IN_SEARCH = 3;

/** Reads the leads from a folder or a web address that holds `leads.json` and the file it names. */
export async function loadLeadsFrom(source: string): Promise<LeadsFile> {
  const read = async (file: string) => {
    if (!/^https?:/.test(source)) return JSON.parse(await readFile(join(source, file), "utf8"));
    const res = await fetch(new URL(file, source.endsWith("/") ? source : `${source}/`));
    if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
    return res.json();
  };
  const { rest, ...start }: LeadsStart = await read("leads.json");
  if (start.format !== "candef-leads" || start.version !== LEADS_FILE_VERSION)
    throw new Error(`the leads at ${source} are not in the format this server reads`);
  const packed: PackedLeads[] = rest ? [start.leads, await read(rest)] : [start.leads];
  const leads = (await Promise.all(packed.map(unpackLeads))).flat();
  if (leads.length !== start.meta.count) throw new Error(`the leads at ${source} are incomplete`);
  return { ...start, leads };
}

const describe = (lead: SiteLead, maxRows = Infinity) => ({
  key: lead.key,
  name: lead.name,
  otherNames: lead.otherNames,
  cities: lead.cities,
  provinces: lead.provinces,
  topics: lead.tags,
  whyListed: [...new Set(lead.tierEvidence.map((e) => ruleText(e.rule)))],
  firstSeenInData: lead.firstDate,
  lastSeenInData: lead.lastDate,
  grants: { agreements: lead.grantAgreements, totalCad: lead.grantValue },
  contracts: {
    count: lead.contractCount,
    totalCad: lead.contractValue,
    nationalDefenceCad: lead.dndContractValue,
  },
  governmentRows: lead.lines.slice(0, maxRows).map((row) => ({
    kind: row.kind,
    date: row.date,
    department: row.department,
    programme: row.programme || undefined,
    title: row.title || undefined,
    description: row.description,
    valueCad: row.value,
    reference: row.ref,
    record: recordUrl(row),
  })),
});

/** The server; the leads are loaded at the first question, and again after a failed attempt. */
export function leadsServer(load: () => Promise<LeadsFile>): McpServer {
  let loading: Promise<LeadsFile> | null = null;
  const answer = async (find: (file: LeadsFile) => object) => {
    try {
      loading ??= load();
      const file = await loading.catch((e: unknown) => {
        loading = null;
        throw e;
      });
      const { dataDate, licence } = file.meta;
      const result = { notice: file.label, dataAsOf: dataDate, licence, ...find(file) };
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 1) }] };
    } catch (e) {
      const text = `The leads could not be read: ${e instanceof Error ? e.message : String(e)}`;
      return { isError: true, content: [{ type: "text" as const, text }] };
    }
  };

  const server = new McpServer({ name: "candef-leads", version: "1.0.0" });
  const annotations = { readOnlyHint: true, idempotentHint: true };
  server.registerTool(
    "search_leads",
    {
      title: "Search CANDEF leads",
      description:
        "Search companies found in Canadian federal grants and contracts data with a defence, security or space link. Returns ranked, unverified leads with the government rows behind them. Cite the rows; a grant or contract proves no product, customer or endorsement. If something is not in the result, say it is unknown.",
      inputSchema: SearchQuery.omit({ tiers: true }).extend({
        limit: z.number().int().min(1).max(MAX_RESULTS).default(10),
      }),
      annotations,
    },
    (query) =>
      answer(({ leads, meta }) => {
        const ranked = rankLeads(leads, { ...query, tiers: meta.tiers }, (row) => row.tags);
        const shown = ranked.slice(0, query.limit).map(({ d }) => describe(d, ROWS_IN_SEARCH));
        return { totalMatches: ranked.length, leads: shown };
      }),
  );
  server.registerTool(
    "get_lead",
    {
      title: "Get one CANDEF lead",
      description:
        "One company by the key a search returned, with every government row stored for it (at most ten; it may have more).",
      inputSchema: z.object({ key: z.string().min(1) }),
      annotations,
    },
    ({ key }) =>
      answer(({ leads }) => {
        const lead = leads.find((l) => l.key === key);
        if (!lead) throw new Error(`no lead has the key ${JSON.stringify(key)}`);
        return { lead: describe(lead) };
      }),
  );
  return server;
}
