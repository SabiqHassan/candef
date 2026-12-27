import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { packLeads } from "../src/domain/leads/packed";
import type { LeadsFile, SiteLead, SiteLine } from "../src/domain/leads/siteData";
import { LEADS_FILE_VERSION, LEADS_LABEL } from "../src/domain/leads/siteTypes";
import { leadsServer, loadLeadsFrom } from "./leads";

const row = (o: Partial<SiteLine>): SiteLine => ({
  ...{ kind: "grant", date: "2025-02-01", department: "National Defence", ownerOrg: "dnd-mdn" },
  ...{ programme: "Innovation for Defence Excellence and Security Program", title: "Swarm" },
  ...{ description: "Fictional drone project", value: 1000, ref: "R1#0", tags: ["uas_drones"] },
  ...o,
});
const lead = (o: Partial<SiteLead>): SiteLead => ({
  ...{ key: "bn:1", name: "Fictional Drones Inc.", otherNames: [], businessNumber: null },
  ...{ cities: ["Ottawa"], provinces: ["ON"], tier: "A", tags: ["uas_drones"] },
  ...{ firstDate: "2025-02-01", lastDate: "2025-02-01", firstGrantDate: "2025-02-01" },
  ...{ firstTimeGrantRecipient: true, grantAgreements: 1, grantCount: 1, contractCount: 0 },
  ...{ grantValue: 1000, contractValue: 0, dndContractValue: 0, csaValue: 0, reason: "" },
  ...{ judgeSaidNo: false, tierEvidence: [{ rule: "1:national-defence-grant", line: 0 }] },
  lines: Array.from({ length: 5 }, (_, i) => row({ ref: `R${i}#0` })),
  ...o,
});
const leads = [
  lead({}),
  lead({
    ...{ key: "bn:2", name: "Fictional Radar Ltd.", provinces: ["BC"], tags: ["space"] },
    lines: [row({ title: "Radar", description: "Fictional radar", tags: ["space"], ref: "R9#0" })],
  }),
];

let folder: string;
const write = (o: object = {}) => {
  const { meta, ...head }: LeadsFile = {
    ...{ format: "candef-leads", version: LEADS_FILE_VERSION, label: LEADS_LABEL, leads: [] },
    meta: {
      ...{ dataDate: "2026-10-13", generatedAt: "", tiers: ["A"], count: 2, isDemo: true },
      ...{ sources: [], licence: "Open Government Licence" },
    },
  };
  const start = { ...head, meta, leads: packLeads(leads.slice(0, 1)), rest: "rest.json", ...o };
  writeFileSync(join(folder, "leads.json"), JSON.stringify(start));
  writeFileSync(join(folder, "rest.json"), JSON.stringify(packLeads(leads.slice(1))));
};
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "candef-mcp-"));
  return () => rmSync(folder, { recursive: true, force: true });
});
afterEach(() => write());

async function connect(load = () => loadLeadsFrom(folder)) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  await leadsServer(load).connect(serverEnd);
  await client.connect(clientEnd);
  onTestFinished(() => client.close());
  return {
    client,
    async call(name: string, args: Record<string, unknown>) {
      const { isError, content } = await client.callTool({ name, arguments: args });
      const [block] = content as { text: string }[];
      return isError ? { error: block!.text } : JSON.parse(block!.text);
    },
  };
}

describe("leads MCP server", () => {
  beforeAll(() => write());

  it("offers two read-only tools", async () => {
    const { tools } = await (await connect()).client.listTools();
    expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      ["search_leads", true],
      ["get_lead", true],
    ]);
  });

  it("searches both files and says what the results are and where they come from", async () => {
    const { call } = await connect();
    const found = await call("search_leads", { tags: ["uas_drones"] });
    expect(found).toMatchObject({ notice: LEADS_LABEL, dataAsOf: "2026-10-13", totalMatches: 1 });
    expect(found.leads[0]).toMatchObject({
      name: "Fictional Drones Inc.",
      whyListed: ["Received a grant or contribution from National Defence"],
    });
    expect(found.leads[0].governmentRows).toHaveLength(3);
    expect(found.leads[0].governmentRows[0].record).toContain("search.open.canada.ca/grants/");
    expect((await call("search_leads", { text: "radar" })).leads[0].key).toBe("bn:2");
    expect(await call("search_leads", { limit: 1 })).toMatchObject({ totalMatches: 2 });
  });

  it("gives one lead with all its rows, and names a key it does not know", async () => {
    const { call } = await connect();
    expect((await call("get_lead", { key: "bn:1" })).lead.governmentRows).toHaveLength(5);
    expect((await call("get_lead", { key: "nope" })).error).toContain('no lead has the key "nope"');
  });

  it("refuses arguments outside the query's shape", async () => {
    const { call } = await connect();
    expect((await call("search_leads", { tags: ["bananas"] })).error).toBeTruthy();
    expect((await call("search_leads", { limit: 500 })).error).toBeTruthy();
  });

  it("explains a file it cannot read, and recovers once the file is right", async () => {
    const { call } = await connect();
    write({ version: 1 });
    expect((await call("search_leads", {})).error).toContain("not in the format");
    write({ rest: null });
    expect((await call("search_leads", {})).error).toContain("incomplete");
    write();
    expect(await call("search_leads", {})).toMatchObject({ totalMatches: 2 });
  });
});
