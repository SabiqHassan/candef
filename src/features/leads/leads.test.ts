/**
 * The lead search page's logic on fictional data: file shape, loading states, URL state, filters,
 * and that the site ranks exactly as the command-line search does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { demoLeadsFile } from "../../../pipeline/ingest/gov/ask/siteDemo";
import { buildLeadsFile, siteFiles } from "../../../pipeline/ingest/gov/ask/siteExport";
import { fixtures, store } from "../../../pipeline/ingest/gov/ask/search/fixtures";
import { searchLeads } from "../../../pipeline/ingest/gov/ask/search";

import { PAGE_LEADS, packLeads, pause, unpackLeads } from "../../domain/leads/packed";
import { LeadsFileSchema, type LeadsFile } from "../../domain/leads/siteData";
import { recordUrl, ruleText } from "../../domain/leads/siteTypes";
import { askInBrowser } from "./browserAsk";
import { loadLeads, searchLeadsIn, type LeadsLoad } from "./leadsData";
import { groupRules, recordsPhrase } from "./LeadsPage";
import {
  EMPTY_STATE,
  activeFilterCount,
  parseState,
  toParams,
  toQuery,
  type LeadsState,
} from "./leadsState";

const demo = demoLeadsFile;
const keys = (r: ReturnType<typeof searchLeadsIn>) => r.hits.map((h) => h.key);

describe("data file", () => {
  it("the demo file is valid, labelled demo, and holds only invented companies", () => {
    const f = LeadsFileSchema.parse(demoLeadsFile());
    expect(f.meta.isDemo).toBe(true);
    expect(f.leads.length).toBeGreaterThan(3);
    expect(f.leads.every((l) => l.name.includes("(fictional)"))).toBe(true);
    expect(f.leads.every((l) => l.key.startsWith("demo:"))).toBe(true);
  });
  it("links a government record without the amendment suffix, and links nothing without a reference", () => {
    expect(
      recordUrl({ kind: "grant", ownerOrg: "nrc-cnrc", ref: "172-2021-2022-Q1-973871#0" }),
    ).toBe(
      "https://search.open.canada.ca/grants/record/nrc-cnrc%2C172-2021-2022-Q1-973871%2Ccurrent",
    );
    expect(recordUrl({ kind: "contract", ownerOrg: "dnd-mdn", ref: "C-2024-2025-Q4-01121" })).toBe(
      "https://search.open.canada.ca/contracts/record/dnd-mdn%2CC-2024-2025-Q4-01121",
    );
    expect(recordUrl({ kind: "grant", ownerOrg: "", ref: "X" })).toBeNull();
    expect(recordUrl({ kind: "grant", ownerOrg: "dnd-mdn", ref: "" })).toBeNull();
  });
  it("explains every tier rule in words", () => {
    for (const r of [
      "1:defence-programme",
      "2:strong-category",
      "4:defence-text",
      "5:large-defence-total",
    ])
      expect(ruleText(r)).not.toBe(r);
    expect(ruleText("9:unknown")).toBe("9:unknown");
  });
});

describe("loading", () => {
  const ok = siteFiles(demoLeadsFile()).at(-1)![1];
  const load = (answer: () => Response) => {
    vi.stubGlobal("fetch", async () => answer());
    return loadLeads(() => {});
  };
  afterEach(() => vi.unstubAllGlobals());
  it("loads a good file", async () => {
    const r = await load(() => new Response(ok));
    expect(r.status).toBe("ready");
  });
  it("a missing file or a host's HTML page is 'missing', not an error", async () => {
    expect((await load(() => new Response("no", { status: 404 }))).status).toBe("missing");
    expect((await load(() => new Response("<html>spa</html>"))).status).toBe("missing");
  });
  it("reports a damaged, incompatible or unreachable file in plain words", async () => {
    // A download cut off partway is a problem to retry, not a missing feature.
    const cut = await load(() => new Response('{"format":"candef-leads","leads":[{'));
    expect(cut.status).toBe("error");
    const broken = { ok: true, status: 200, text: () => Promise.reject(new TypeError("network")) };
    expect((await load(() => broken as unknown as Response)).status).toBe("error");
    const bad = await load(() => new Response(JSON.stringify({ format: "x" })));
    expect(bad).toMatchObject({ status: "error" });
    const future = await load(
      () => new Response(JSON.stringify({ ...JSON.parse(ok), version: 99 })),
    );
    expect(future).toMatchObject({ status: "error" });
    const down = await load(() => {
      throw new Error("offline");
    });
    expect(down).toMatchObject({ status: "error" });
    const server = await load(() => new Response("e", { status: 500 }));
    expect(server).toMatchObject({ status: "error" });
    if (server.status === "error")
      expect(server.message).not.toMatch(/stack|undefined|SyntaxError/);
  });
  it("tells a file of the earlier format from a damaged one", async () => {
    const old = await load(() => new Response(JSON.stringify({ ...demoLeadsFile(), version: 1 })));
    expect(old).toMatchObject({ status: "error" });
    expect(old.status === "error" && old.message).toMatch(/cannot read the leads data. Reloading/);
  });
});

/** More fictional leads than the first screen holds. */
const manyLeads = (): LeadsFile => {
  const file = demo();
  const leads = Array.from({ length: 40 }, (_, i) =>
    file.leads.map((lead) => ({
      ...lead,
      key: `${lead.key}-${i}`,
      name: i % 2 ? lead.name : `${lead.name} ${i}`,
      grantValue: lead.grantValue + i,
    })),
  ).flat();
  return { ...file, leads, meta: { ...file.meta, count: leads.length } };
};
const byKey = (leads: LeadsFile["leads"]) => [...leads].sort((a, b) => (a.key < b.key ? -1 : 1));

describe("the two files of the leads page", () => {
  const file = manyLeads();
  const [[restName, restText], [, startText]] = siteFiles(file) as [
    [string, string],
    [string, string],
  ];
  /** Serves the two files; an answer given for one of them replaces it. */
  const serve = (answers: { start?: () => Response; rest?: () => Response } = {}) => {
    const asked: [file: string, cache?: string][] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const name = url.split("/").pop()!;
      asked.push([name, init?.cache]);
      if (name === "leads.json") return answers.start?.() ?? new Response(startText);
      if (name === restName) return answers.rest?.() ?? new Response(restText);
      return new Response("", { status: 404 });
    });
    return asked;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("packing changes nothing", async () => {
    for (const leads of [file.leads, demo().leads, []])
      expect(await unpackLeads(JSON.parse(JSON.stringify(packLeads(leads))))).toEqual(leads);
  });
  it("a pause between two pieces of work does not wait for a timer", async () => {
    vi.useFakeTimers();
    try {
      await pause();
    } finally {
      vi.useRealTimers();
    }
  });
  it("the files hold plain ASCII, which a browser reads twice as fast", () => {
    const accents = demo();
    accents.leads[0]!.name = "Étoile du Nord… 𝛂";
    const [[, text]] = siteFiles(accents) as [[string, string]];
    expect(text).toMatch(/^[ -~]*$/);
    expect(JSON.parse(text).leads[0].name).toContain("Étoile du Nord… 𝛂");
  });
  it("small data fits in one file; a changed lead changes the name of the second", () => {
    expect(siteFiles(demo(), "x").map(([name]) => name)).toEqual(["x.json"]);
    const changed = manyLeads();
    changed.leads.forEach((lead) => (lead.reason += "!"));
    expect(siteFiles(file)[0]![0]).toBe(restName);
    expect(siteFiles(changed)[0]![0]).not.toBe(restName);
  });
  it("shows the first screen of an empty search first, then has every lead", async () => {
    const asked = serve();
    const seen: LeadsLoad[] = [];
    const end = await loadLeads((load) => seen.push(load));
    expect(asked).toEqual([
      ["leads.json", "no-cache"],
      [restName, "no-cache"],
    ]);
    // A shared lead opens as soon as it is there; searching starts when the words are prepared.
    expect(
      seen.map((load) => load.status === "ready" && [load.data.leads.length, load.rest]),
    ).toEqual([
      [PAGE_LEADS, "loading"],
      [file.leads.length, "loading"],
      [file.leads.length, "loaded"],
    ]);
    const [first, , all] = seen.map((load) => (load.status === "ready" ? load.data : demo()));
    expect(end).toBe(seen[2]);
    expect(first!.leads).toEqual(searchLeadsIn(file).hits);
    expect(first!.leads).toHaveLength(PAGE_LEADS);
    expect(first!.meta.count).toBe(file.leads.length);
    expect(byKey(all!.leads)).toEqual(byKey(file.leads));
    for (const query of [{}, { text: "drone" }, { provinces: ["QC"] }, { maxTotalValue: 100_010 }])
      expect(searchLeadsIn(all!, query)).toEqual(searchLeadsIn(file, query));
  });
  it("keeps the first screen when the second file fails, and says why", async () => {
    const reason = async (rest: () => Response) => {
      serve({ rest });
      const end = await loadLeads(() => {});
      expect(end).toMatchObject({ status: "ready", data: { meta: file.meta } });
      return end.status === "ready" && typeof end.rest === "object" ? end.rest.error : "no error";
    };
    const updated = /updated while this page was open/;
    expect(await reason(() => new Response("", { status: 404 }))).toMatch(updated);
    expect(await reason(() => new Response("<html>spa</html>"))).toMatch(updated);
    expect(await reason(() => new Response("", { status: 503 }))).toMatch(/HTTP 503/);
    expect(await reason(() => Response.error())).toMatch(/HTTP 0/);
    for (const cut of [restText.slice(0, 500), "{}", "null", JSON.stringify(packLeads([]))])
      expect(await reason(() => new Response(cut)), cut.slice(0, 20)).toMatch(/damaged|updated/);
    expect(
      await reason(() => {
        throw new TypeError("offline");
      }),
    ).toMatch(/could not be reached/);
  });
  it("a failure can be tried again; the assistant waits for every lead", async () => {
    vi.resetModules();
    const { sharedLeads, allLeads } = await import("./leadsData");
    const offline = () => {
      throw new TypeError("offline");
    };
    serve({ rest: offline });
    await expect(allLeads()).rejects.toThrow(/could not be reached/);
    // The connection is still down: the leads on the screen stay.
    serve({ start: offline });
    const still = await sharedLeads();
    expect(still).toMatchObject({ status: "error" });
    const asked = serve();
    expect((await allLeads()).leads).toHaveLength(file.leads.length);
    await sharedLeads();
    expect(asked).toHaveLength(2);
  });
});

describe("URL state", () => {
  it("round-trips every filter", () => {
    const s: LeadsState = {
      q: "drone swarm",
      tags: ["uas_drones", "space"],
      province: "ON",
      programme: "ideas",
      since: "2022",
      firstGrantOnly: true,
      maxValue: 500_000,
      selected: "bn:123456789",
    };
    expect(parseState(toParams(s))).toEqual(s);
    expect(activeFilterCount(s)).toBe(7);
  });
  it("ignores unknown or malformed values instead of failing", () => {
    const s = parseState(
      new URLSearchParams(
        "tag=nope,space&prov=ZZ&prog=x&since=1999&max=7&first=0&q=" + "a".repeat(500),
      ),
    );
    expect(s.tags).toEqual(["space"]);
    expect([s.province, s.programme, s.since, s.maxValue, s.firstGrantOnly]).toEqual([
      "",
      "",
      "",
      0,
      false,
    ]);
    expect(s.q).toHaveLength(200);
  });
  it("an empty state has no filters and no query", () => {
    expect(toParams(EMPTY_STATE).toString()).toBe("");
    expect(toQuery(EMPTY_STATE)).toEqual({});
  });
});

describe("filters on the demo leads", () => {
  it("a word finds its synonyms (drone finds UAS wording)", () => {
    expect(keys(searchLeadsIn(demo(), { text: "drone" }))).toEqual(
      expect.arrayContaining(["demo:tidewater-uas", "demo:alder-ridge"]),
    );
  });
  it("province, sector, programme, first-grant and money filters narrow the list", () => {
    const i = demo();
    // The assistant's model can break the tool's types: no match, not an error.
    expect(searchLeadsIn(i, { provinces: "QC" as unknown as string[] }).hits).toEqual([]);
    expect(searchLeadsIn(i, { provinces: ["QC"] }).hits.map((h) => h.provinces[0])).toEqual([
      "QC",
      "QC",
    ]);
    expect(keys(searchLeadsIn(i, { tags: ["space"] }))).toEqual(["demo:orbit-line"]);
    expect(keys(searchLeadsIn(i, { programmes: ["ideas"] })).sort()).toEqual([
      "demo:alder-ridge",
      "demo:tidewater-uas",
    ]);
    expect(searchLeadsIn(i, { maxTotalValue: 100_000 }).hits.map((h) => h.key)).toEqual([
      "demo:cipher-mesh",
    ]);
    // Contract-only vendors have one or no grant: "one grant so far" needs exactly one grant agreement.
    const first = searchLeadsIn(i, { firstTimeGrantRecipient: true });
    expect(first.hits.every((h) => h.grantAgreements === 1)).toBe(true);
    expect(first.hits.some((h) => h.key === "demo:northwind-optics")).toBe(false);
  });
  it("a filter that a model left null is no filter", () => {
    const query = { tags: null, departments: null, programmes: null, categories: null } as object;
    expect(searchLeadsIn(demo(), query).total).toBe(demo().leads.length);
  });
  it("keeps a company whose government money adds up to less than nothing", () => {
    const file = demo();
    file.leads[0]!.grantValue = -5_000;
    expect(searchLeadsIn(file).total).toBe(file.leads.length);
    // Its place, and that of every other lead, does not depend on the order of the file.
    const order = keys(searchLeadsIn(file));
    for (let i = 0; i < file.leads.length; i++) {
      file.leads.push(file.leads.shift()!);
      expect(keys(searchLeadsIn(file))).toEqual(order);
    }
  });
  it("no match gives an empty result, not an error", () => {
    expect(searchLeadsIn(demo(), { text: "xylophone" }).total).toBe(0);
  });
  it("lists every matched company in the count but shows at most the limit", () => {
    const r = searchLeadsIn(demo(), { limit: 2 });
    expect(r.hits).toHaveLength(2);
    expect(r.total).toBeGreaterThan(2);
  });
});

describe("one implementation: the site ranks as the command line does", () => {
  const queries = [
    { text: "drone" },
    { text: "satellite" },
    { tags: ["space" as const] },
    { provinces: ["ON"] },
    { text: "robot autonomous" },
    { programmes: ["ideas"] },
    { maxTotalValue: 100_000 },
    {},
  ];
  it("gives the same companies in the same order for the same query", async () => {
    const docs = fixtures();
    const file = buildLeadsFile(docs, {
      dataDate: "2026-10-13",
      tiers: ["A", "B", "C", "D"],
      isDemo: false,
    });

    for (const q of queries) {
      const cli = await searchLeads(store(), { ...q, tiers: ["A", "B", "C", "D"], limit: 100 });
      const site = searchLeadsIn(file, { ...q, tiers: ["A", "B", "C", "D"] });
      expect(
        site.hits.map((h) => h.key),
        JSON.stringify(q),
      ).toEqual(cli.cards.map((c) => c.key));
      expect(site.total).toBe(cli.total);
    }
  });
});

describe("detail text", () => {
  it("groups a repeated rule into one line", () => {
    const g = groupRules([
      { rule: "4:defence-text", line: 2 },
      { rule: "4:defence-text", line: 3 },
      { rule: "1:defence-programme", line: 0 },
      { rule: "4:defence-text", line: 3 },
    ]);
    expect(g).toEqual([
      { rule: "4:defence-text", lines: [3, 4] },
      { rule: "1:defence-programme", lines: [1] },
    ]);
    expect(recordsPhrase([1])).toBe("record 1 below");
    expect(recordsPhrase([3, 4, 5])).toBe("records 3, 4 and 5 below");
    expect(recordsPhrase([3, 4, 5, 6, 7])).toBe("records 3, 4, 5 and 2 more below");
  });
});

describe("asking with the visitor's own key", () => {
  const KEY = "sk-ant-test-0123";
  const ask = (apiKey = KEY) =>
    askInBrowser({ apiKey, model: "m", question: "drones?", data: async () => demo() });
  type Sent = { url: string; key: string; body: Record<string, unknown> & { messages: unknown[] } };
  /** Answers each request with the next reply and records what was sent. */
  const anthropic = (...replies: (() => Response)[]) => {
    const sent: Sent[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const key = (init.headers as Record<string, string>)["x-api-key"]!;
      sent.push({ url, key, body: JSON.parse(init.body as string) });
      return replies[Math.min(sent.length, replies.length) - 1]!();
    });
    return sent;
  };
  const text =
    (t: string, stop_reason = "end_turn") =>
    () =>
      Response.json({ stop_reason, content: [{ type: "text", text: t }] });
  const search = (input: object) => () =>
    Response.json({
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "t1", name: "search_leads", input }],
    });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the key only to Anthropic, runs the search it asks for and returns the answer", async () => {
    const sent = anthropic(search({ text: "drone", limit: 99 }), text(" Two companies. "));
    expect(await ask()).toBe("Two companies.");
    expect(sent.map((s) => [s.url, s.key])).toEqual([
      ["https://api.anthropic.com/v1/messages", KEY],
      ["https://api.anthropic.com/v1/messages", KEY],
    ]);
    expect(JSON.stringify(sent.map((s) => s.body))).not.toContain(KEY);
    expect(sent[0]!.body).toMatchObject({ model: "m", tool_choice: { type: "auto" } });
    expect(sent[1]!.body.messages).toHaveLength(3);
    expect(sent[1]!.body.messages[2]).toMatchInlineSnapshot(`
      {
        "content": [
          {
            "content": "{"totalMatches":3,"shown":3,"leads":[{"name":"Tidewater UAS Labs (fictional)","provinces":["NB"],"cities":["Portsmouth Bay"],"tags":["uas_drones"],"firstSeen":"2025-05-05","firstGrantDate":"2025-05-05","firstTimeGrantRecipient":true,"grantAgreements":1,"totalGrantValue":180000,"totalContractValue":0,"triageReason":"Drone payload delivery work with defence funding","evidence":[{"kind":"grant","date":"2025-05-05","department":"National Defence","programmeOrCategory":"Innovation for Defence Excellence and Security Program","title":"Precision payload drop for uncrewed aircraft (demo)","value":180000,"ref":"DEMO-G-0008"}]},{"name":"Alder Ridge Robotics (fictional)","provinces":["ON"],"cities":["Fictionville"],"tags":["robotics_autonomy","uas_drones"],"firstSeen":"2025-04-01","firstGrantDate":"2025-04-01","firstTimeGrantRecipient":true,"grantAgreements":1,"totalGrantValue":250000,"totalContractValue":0,"triageReason":"Funded for uncrewed ground and air vehicle projects","evidence":[{"kind":"grant","date":"2025-04-01","department":"National Defence","programmeOrCategory":"Innovation for Defence Excellence and Security Program","title":"Cooperative uncrewed ground vehicle swarm navigation (demo)","value":250000,"ref":"DEMO-G-0001"}]},{"name":"Harbour Light Sonar Inc. (fictional)","provinces":["NS"],"cities":["Portsmouth Bay"],"tags":["maritime_naval","sensors_optics_radar"],"firstSeen":"2024-09-10","firstGrantDate":"2024-09-10","firstTimeGrantRecipient":true,"grantAgreements":1,"totalGrantValue":600000,"totalContractValue":0,"triageReason":"Underwater sensing work for naval and coast guard users","evidence":[{"kind":"grant","date":"2024-09-10","department":"Atlantic Canada Opportunities Agency","programmeOrCategory":"Regional Defence Investment Initiative (RDII)","title":"Compact sonar array for small vessels (demo)","value":600000,"ref":"DEMO-G-0004"}]}]}",
            "tool_use_id": "t1",
            "type": "tool_result",
          },
        ],
        "role": "user",
      }
    `);
  });
  it("explains every failure without repeating the key", async () => {
    const failure = async (...replies: (() => Response)[]) => {
      anthropic(...replies);
      return ask().catch((e: Error) => e.message);
    };
    const status =
      (code: number, body: object = {}) =>
      () =>
        Response.json(body, { status: code });
    expect([
      await ask("sk ant").catch((e: Error) => e.message),
      await failure(status(401)),
      await failure(status(429)),
      await failure(status(400, { error: { message: "credit balance is too low" } })),
      await failure(() => new Response("oops", { status: 500 })),
      await failure(() => new Response("{cut")),
      await failure(() => {
        throw new TypeError("offline");
      }),
      await failure(text("Partial", "max_tokens")),
      await failure(text("")),
      await failure(search({ text: "drone" })),
    ]).toMatchInlineSnapshot(`
      [
        "That key contains a space or an unusual character. Paste it again.",
        "Anthropic rejected that key (401). Check it and try again.",
        "Anthropic says you are over a rate or spending limit (429). Try again later.",
        "Anthropic returned an error (HTTP 400). credit balance is too low",
        "Anthropic returned an error (HTTP 500).",
        "The answer was interrupted. Check your connection and try again.",
        "Could not reach api.anthropic.com. Check your connection and try again.",
        "Partial

      (The answer was cut off at the length limit. Ask for fewer companies.)",
        "The model returned no answer.",
        "The model kept searching without answering. Try a narrower question.",
      ]
    `);
  });
});
