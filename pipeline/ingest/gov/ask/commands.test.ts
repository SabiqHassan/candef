/**
 * What the grant-ask commands and the local ask page print and write, end to end, on fictional data.
 * No network and no key: the paid commands are only run up to the point where they refuse.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "./cli";

const ASK = "research-cache/grant-ask";
const GRANT_COLUMNS =
  "recipient_type,recipient_legal_name,recipient_business_number,recipient_city,recipient_province,recipient_postal_code,agreement_start_date,ref_number,amendment_number,agreement_value,prog_name_en,owner_org,owner_org_title,agreement_title_en,description_en";
const GRANTS = [
  "F,Acme Drones Inc.|Drones Acme,123456789RC0001,Ottawa,ON,K1N 5M3,2024-01-01,R1,0,1000,IRAP,nrc-cnrc,National Research Council,Drone navigation,A project",
  "F,Acme Drones Inc.,123456789RC0001,Ottawa,ON,K1N 5M3,2024-02-01,R1,1,2500.4,IRAP,nrc-cnrc,National Research Council,Drone navigation,A project",
  "F,Acme Drones Incorporated,123456789RC0001,Gatineau,QC,,2023-01-01,R2,0,10,IDEaS,dnd-mdn,National Defence,Swarm,Text",
  "F,Farm Co,,Regina,SK,S4P 1A1,2020-05-05,F1,0,70,Summer Jobs,esdc-edsc,Employment,Helper,Harvest",
  "P,Some Person,,Regina,SK,S4P 1A1,2020-05-05,P1,0,70,Summer Jobs,esdc-edsc,Employment,Helper,Harvest",
];
const CONTRACT_COLUMNS =
  "vendor_name,vendor_postal_code,contract_date,contract_value,description_en,owner_org,owner_org_title,reference_number";
const CONTRACTS = [
  'Acme Drones Inc.,K1N,2025-01-01,"5,000.00",Radar equipment,dnd-mdn,National Defence | Défense nationale,C-1',
  'Acme Drones Inc.,K1N,2025-01-01,"5,000.00",Radar equipment,dnd-mdn,National Defence | Défense nationale,C-1b',
  "Guard Ltd.,T2N,2021-01-01,900,Furniture,rcmp-grc,RCMP,C-2",
];

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "ask-cmd-"));
  await mkdir(join(root, "research"));
  await writeFile(join(root, "grants.csv"), [GRANT_COLUMNS, ...GRANTS].join("\n"));
  await writeFile(join(root, "contracts.csv"), [CONTRACT_COLUMNS, ...CONTRACTS].join("\n"));
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((s: string) => void printed.push(s));
  const run = async (...argv: string[]) => {
    printed.length = 0;
    const code = await main(argv, root);
    return `exit ${code}\n${printed.join("\n")}`;
  };
  const file = (path: string) => readFile(join(root, ASK, path), "utf8");
  const profiles = join(root, ASK, "full/profiles.jsonl");
  await run(
    ...["profiles", "--grants", join(root, "grants.csv")],
    ...["--contracts", join(root, "contracts.csv"), "--out", `${ASK}/full`],
  );
  return { root, run, file, profiles, first: `exit 0\n${printed.join("\n")}` };
}
afterEach(() => vi.restoreAllMocks());

describe("grant-ask commands", () => {
  it("profiles, export, status, ingest-md, import, merge, report, estimate and index", async () => {
    const { root, run, file, profiles, first } = await setup();
    expect(first).toMatchInlineSnapshot(`
      "exit 0
      {
        "grantRows": 5,
        "skippedNotCompany": 1,
        "contractRows": 3,
        "contractsLinked": 2,
        "contractsAmbiguous": 0,
        "contractOnlyCompanies": 1,
        "companies": 3
      }"
    `);
    expect(await file("full/profiles.jsonl")).toMatchInlineSnapshot(`
      "{"key":"bn:123456789","name":"Acme Drones Inc.","otherNames":["Acme Drones Incorporated"],"businessNumber":"123456789","cities":["Ottawa","Gatineau"],"provinces":["ON","QC"],"areas":["K1N"],"grantCount":2,"contractCount":1,"grantValue":2510,"contractValue":5000,"dndContractValue":5000,"firstDate":"2023-01-01","lastDate":"2025-01-01","lines":[{"kind":"contract","date":"2025-01-01","department":"National Defence","ownerOrg":"dnd-mdn","programme":"","title":"","description":"Radar equipment","value":5000,"ref":"C-1b"},{"kind":"grant","date":"2023-01-01","department":"National Defence","ownerOrg":"dnd-mdn","programme":"IDEaS","title":"Swarm","description":"Text","value":10,"ref":"R2#0"},{"kind":"grant","date":"2024-02-01","department":"National Research Council","ownerOrg":"nrc-cnrc","programme":"IRAP","title":"Drone navigation","description":"A project","value":2500.4,"ref":"R1#1"}]}
      {"key":"n:FARM|REGINA","name":"Farm Co","otherNames":[],"businessNumber":null,"cities":["Regina"],"provinces":["SK"],"areas":["S4P"],"grantCount":1,"contractCount":0,"grantValue":70,"contractValue":0,"dndContractValue":0,"firstDate":"2020-05-05","lastDate":"2020-05-05","lines":[{"kind":"grant","date":"2020-05-05","department":"Employment","ownerOrg":"esdc-edsc","programme":"Summer Jobs","title":"Helper","description":"Harvest","value":70,"ref":"F1#0"}]}
      {"key":"n:GUARD|T2N","name":"Guard Ltd.","otherNames":[],"businessNumber":null,"cities":[],"provinces":[],"areas":["T2N"],"grantCount":0,"contractCount":1,"grantValue":0,"contractValue":900,"dndContractValue":0,"firstDate":"2021-01-01","lastDate":"2021-01-01","lines":[{"kind":"contract","date":"2021-01-01","department":"RCMP","ownerOrg":"rcmp-grc","programme":"","title":"","description":"Furniture","value":900,"ref":"C-2"}]}
      "
    `);
    expect(await run("export", "--profiles", profiles, "--out", `${ASK}/c`, "--size", "2"))
      .toMatchInlineSnapshot(`
      "exit 0
      3 companies in 2 chunk files"
    `);
    expect(await file("c/chunk-001.txt")).toMatchInlineSnapshot(`
      "[001] Acme Drones Inc. | Ottawa, Gatineau ON, QC | 2 grant(s), 1 contract(s), 2023-01-01 to 2025-01-01
        - contract | 2025-01-01 | National Defence | Radar equipment | CA$5,000
        - grant | 2023-01-01 | National Defence | IDEaS | Swarm | Text
        - grant | 2024-02-01 | National Research Council | IRAP | Drone navigation | A project

      [002] Farm Co | Regina SK | 1 grant(s), 2020-05-05 to 2020-05-05
        - grant | 2020-05-05 | Employment | Summer Jobs | Helper | Harvest"
    `);
    expect(await file("c/manifest.json")).toMatchInlineSnapshot(`
      "{
        "chunkSize": 2,
        "chunks": [
          {
            "file": "chunk-001.txt",
            "verdictFile": "verdicts-001.txt",
            "keys": [
              "bn:123456789",
              "n:FARM|REGINA"
            ]
          },
          {
            "file": "chunk-002.txt",
            "verdictFile": "verdicts-002.txt",
            "keys": [
              "n:GUARD|T2N"
            ]
          }
        ]
      }"
    `);
    expect(await run("status", "--dir", `${ASK}/c`)).toMatchInlineSnapshot(`
      "exit 0
      0/2 chunks complete; next to judge: chunk-001.txt, chunk-002.txt"
    `);
    await writeFile(
      join(root, "export.md"),
      "FILE chunk-001.txt\n1 | no | a\n**2** | YES | b\nFILE chunk-002.txt\n1 | maybe | c\n",
    );
    expect(await run("ingest-md", "--dir", `${ASK}/c`, "--file", join(root, "export.md")))
      .toMatchInlineSnapshot(`
      "exit 1
      accepted: 1 (chunk-001.txt)
      rejected: 1
        chunk-002.txt: missing numbers 1 | malformed lines in the export (line 5: "1 | maybe | c")
      not present in the export: 0
      note: no "web search used" line found
      1/2 chunks complete; still to judge: chunk-002.txt"
    `);
    expect(await run("import", "--dir", `${ASK}/c`, "--profiles", profiles)).toMatchInlineSnapshot(`
      "exit 0
      3 companies (1 unanswered, counted as unsure)
      3 companies
      by verdict:
        no: 1
        yes: 1
        unsure: 1
      by status:
        in: 2
        kept_by_safety_net: 1
      safety-net signals:
        none: 2
        National Defence contract; National Defence grant or contribution; defence programme: IDEaS: 1"
    `);
    // Only some of the companies in the profiles file were exported.
    await run("export", "--profiles", profiles, "--out", `${ASK}/part`, "--start", "2");
    expect(await run("import", "--dir", `${ASK}/part`, "--profiles", profiles)).toContain(
      "\n1 companies (1 unanswered, counted as unsure)\n",
    );
    expect(await file("c/triage.jsonl")).toMatchInlineSnapshot(`
      "{"key":"bn:123456789","name":"Acme Drones Inc.","businessNumber":"123456789","verdict":"no","reason":"a","signals":["National Defence contract","National Defence grant or contribution","defence programme: IDEaS"],"notes":[],"status":"kept_by_safety_net","profileHash":"33560436ec8650a5","judge":"manual"}
      {"key":"n:FARM|REGINA","name":"Farm Co","businessNumber":null,"verdict":"yes","reason":"b","signals":[],"notes":[],"status":"in","profileHash":"db9c873eb10cfdb4","judge":"manual"}
      {"key":"n:GUARD|T2N","name":"Guard Ltd.","businessNumber":null,"verdict":"unsure","reason":"no answer from judge","signals":[],"notes":[],"status":"in","profileHash":"2941dabde4259f77","judge":"manual"}
      "
    `);
    expect(await run("merge", "--dirs", `${ASK}/c,${ASK}/c`, "--out", `${ASK}/all`))
      .toMatchInlineSnapshot(`
      "exit 0
      3 companies merged
      3 companies
      by verdict:
        no: 1
        yes: 1
        unsure: 1
      by status:
        in: 2
        kept_by_safety_net: 1
      safety-net signals:
        none: 2
        National Defence contract; National Defence grant or contribution; defence programme: IDEaS: 1"
    `);
    expect(await file("all/triage.jsonl")).toBe(await file("c/triage.jsonl"));
    expect(await run("estimate", "--profiles", profiles, "--start", "1", "--count", "5"))
      .toMatchInlineSnapshot(`
      "exit 0
      2 companies, claude-haiku-5-5: about 294 input and 50 output tokens, about $0.00 (estimate; known models: claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5)"
    `);
    const triage = join(root, ASK, "all/triage.jsonl");
    expect(await run("index", "--profiles", profiles, "--triage", triage)).toMatchInlineSnapshot(`
      "exit 0
      {
        "total": 3,
        "byTier": {
          "A": 1,
          "B": 0,
          "C": 1,
          "D": 1,
          "out": 0
        },
        "byTag": {
          "uas_drones": 1,
          "sensors_optics_radar": 1,
          "logistics_supply": 1
        },
        "byProvince": {
          "ON": 1,
          "QC": 1,
          "SK": 1,
          "?": 1
        },
        "byJudge": {
          "manual": 3
        },
        "judgeSaidNoInA": 1,
        "byTierRule": {
          "1:national-defence-grant": 1,
          "2:strong-category": 1,
          "4:defence-text": 1,
          "D:judge-only": 1,
          "C:public-safety-supplier": 1
        },
        "firstTimeGrantRecipients": 1
      }"
    `);
  });

  it("refuses bad input in plain words", async () => {
    const { run, profiles } = await setup();
    const refusal = (...argv: string[]) => run(...argv).catch((e: Error) => e.message);
    const refusals = await Promise.all([
      refusal("profiles"),
      refusal("report"),
      refusal("status"),
      refusal("ingest-md"),
      refusal("pool"),
      refusal("merge"),
      refusal("estimate"),
      refusal("export", "--profiles", profiles),
      refusal("import", "--profiles", profiles),
      refusal("triage", "--profiles", profiles),
      refusal("triage", "--profiles", profiles, "--out", `${ASK}/t`, "--max-usd", "1"),
      refusal("nonsense", "--profiles", profiles),
      refusal("export", "--profiles", profiles, "--out", "research-cache/elsewhere"),
      refusal("estimate", "--profiles", profiles, "--model", "gpt-x"),
    ]);
    expect(refusals).toMatchInlineSnapshot(`
      [
        "usage: profiles --grants --contracts --out",
        "usage: report --triage <triage.jsonl>",
        "usage: status --dir <chunks dir>",
        "usage: ingest-md --dir <chunks dir> --file <export.md>",
        "usage: pool --dir <chunks dir> --providers <providers.json> [--keys <keys.env>]",
        "usage: merge --dirs <a>,<b> --out <dir>",
        "usage: estimate --profiles <profiles.jsonl>",
        "usage: export --profiles --out",
        "usage: import --dir <chunks dir> --profiles",
        "usage: triage --profiles --out --max-usd N --yes",
        "this spends money: pass --max-usd <dollars> and --yes (see \`estimate\` first)",
        "commands: profiles, estimate, export, import, triage, report",
        "--out must be inside research-cache/grant-ask/",
        "no price known for gpt-x",
      ]
    `);
  });
});

describe("local ask page", () => {
  it("serves the page, answers with a reason when no provider is set, and nothing else", async () => {
    const root = await mkdtemp(join(tmpdir(), "ask-page-"));
    const repo = resolve(import.meta.dirname, "../../../..");
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const server = spawn(
      process.execPath,
      ["--import", tsx, join(repo, "scripts/leads-ask-server.ts"), "--port", "4391"],
      { cwd: root },
    );
    try {
      const started = await new Promise((ready, fail) => {
        server.stdout.once("data", (d) => ready(String(d).trim()));
        server.stderr.once("data", (d) => fail(new Error(String(d))));
      });
      expect(started).toBe("Grants search on http://localhost:4391");
      const at = "http://127.0.0.1:4391";
      const page = await (await fetch(at)).text();
      expect(createHash("sha256").update(page).digest("hex").slice(0, 16)).toMatchInlineSnapshot(
        `"64fcb50d81b607f4"`,
      );
      const ask = async (body: string) =>
        (await (await fetch(`${at}/api/ask`, { method: "POST", body })).json()) as object;
      expect(await ask("not json")).toEqual({ error: "Empty question." });
      expect(await ask('{"question":"drones?"}')).toEqual({
        error: `Missing ${join(root, ASK, "search-providers.json")}. See docs/LEADS_SEARCH.md ("Adding a key").`,
      });
      expect((await fetch(`${at}/other`)).status).toBe(404);
    } finally {
      server.kill();
    }
  });
});
