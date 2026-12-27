/**
 * From the check's page to an approval, on a TEMPORARY fictional research folder only. Nothing here
 * touches research/; agents never run `candef apply-decisions` on real data.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { hasValidReview } from "../../compile/hash";
import { applyDecisions, planDecisions, type DecisionsFile } from "../decisions";
import { loadResearchCorpusUncached } from "../load";
import { buildWorkspace } from "../workspace";
import { confirmBatch, runCheck, storedCheck, type CheckFile } from "./run";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })));

const TODAY = "2026-12-24";
const PAGE = "Corporate name: Fictional Alpha Inc. Status: Active. Founded in 2019. Ottawa, ON.";
const SCOPE = { name: "fict-alpha", companies: ["fict-alpha"], records: null };
const FACTS = [
  { id: "asr_name", predicate: "legal_name", value: "Fictional Alpha Inc." },
  { id: "asr_year", predicate: "founded_year", value: 2019 },
  { id: "asr_place", predicate: "operations_location", value: { city: "Ottawa", province: "ON" } },
  // Not on the page.
  { id: "asr_number", predicate: "registry_id", value: { system: "ca", value: "1234567" } },
  {
    id: "asr_elig",
    predicate: "eligibility",
    epistemic: "analyst_interpretation",
    value: { decision: "included", rationale: "Fictional rationale." },
  },
];

function setup() {
  const root = mkdtempSync(join(tmpdir(), "candef-check-"));
  roots.push(root);
  const cache = join(root, "cache");
  for (const d of ["sources", "orgs", "cache/captures", "cache/check"])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(cache, "captures", "page.txt"), PAGE);
  const sha = createHash("sha256").update(PAGE).digest("hex");
  writeFileSync(join(root, "taxonomy.yaml"), "[]\n");
  const source = {
    kind: "registry",
    tier: "T1",
    publisher: "Fictional Registry",
    title: "Fictional",
    url: "https://example.invalid/r",
    publishedOn: null,
    retrievedAt: "2026-10-15T00:00:00Z",
    originGroup: "og:src_fict",
    textSha256: null,
    permissions: {
      capture: "allowed",
      retainInternal: "allowed",
      quoteInternal: "allowed",
      redistributeExcerpt: "unknown",
      automatedCollection: "allowed",
      attributionRequired: null,
      basis: "fictional",
      termsReviewedAt: "2026-10-15",
    },
    captures: [
      {
        id: "cap_page",
        retrievedAt: "2026-10-15T00:00:00Z",
        method: "http",
        httpStatus: 200,
        rawSha256: sha,
        textSha256: sha,
        path: "captures/page.txt",
      },
    ],
  };
  writeFileSync(join(root, "sources", "src_aaaaaaaaaaaa.yaml"), stringify(source));
  const org = { id: "org_fict", kind: "company", slug: "fict-alpha", name: "Fictional Alpha" };
  const src = [{ source: "src_aaaaaaaaaaaa", capture: "cap_page", locator: "overview" }];
  const file = join(root, "orgs", "fict-alpha.yaml");
  const facts = FACTS.map((f) => ({ epistemic: "sourced_fact", ...f, src }));
  writeFileSync(file, stringify({ org, defaults: { createdBy: "test" }, facts }));
  const load = () => loadResearchCorpusUncached(root).corpus!;
  const run = async () => {
    const stored = await runCheck(load(), { cacheDir: cache, today: TODAY, scope: SCOPE });
    writeFileSync(join(cache, "check", "fict-alpha.json"), JSON.stringify(stored));
    return stored;
  };
  const page = (check: CheckFile) => buildWorkspace(root, { today: TODAY, cacheDir: cache, check });
  return { root, cache, file, load, run, page };
}

type Choice = "approve" | "reject" | "confirm" | "wrong";
/** What the page exports for these choices; `opened` lists the records whose source was opened. */
function exported(
  { batch, records, audit }: CheckFile,
  choices: Record<string, Choice>,
  opened = records.map((r) => r.id),
): DecisionsFile {
  const made = records.flatMap(({ id, kind, hash }) => {
    const choice = choices[id];
    const seen = { id, hash, sourceOpened: opened.includes(id) };
    return choice ? [{ choice, kind, seen }] : [];
  });
  const reason = (choice: Choice) =>
    choice === "reject" || choice === "wrong" ? { reason: "Fictional reason" } : {};
  return {
    format: "candef-review-decisions",
    version: 2,
    workspace: { fingerprint: "f".repeat(64), generatedAt: TODAY },
    tiers: { batch },
    exportedAt: `${TODAY}T12:00:00Z`,
    decisions: made
      .filter(({ seen }) => !audit.includes(seen.id))
      .map(({ choice, kind, seen }) => ({
        ...seen,
        kind,
        decision: choice as "approve" | "reject",
        ...reason(choice),
      })),
    audit: made
      .filter(({ seen }) => audit.includes(seen.id))
      .map(({ choice, seen }) => ({
        ...seen,
        verdict: choice as "confirm" | "wrong",
        ...reason(choice),
      })),
  };
}
const OWNER = { reviewer: "Owner Name", at: TODAY, includeUnopened: false };
const AUDIT = { asr_name: "confirm", asr_year: "confirm", asr_place: "confirm" } as const;

describe("the check of a research folder", () => {
  it("sorts the records and draws the audit", async () => {
    const { run } = setup();
    const { records, counts, audit } = await run();
    expect(Object.fromEntries(records.map((r) => [r.id, r.result]))).toEqual({
      asr_name: "passes",
      asr_year: "passes",
      asr_place: "passes",
      asr_number: "fix_first",
      asr_elig: "needs_you",
    });
    expect(counts).toEqual({ passes: 3, needs_you: 1, fix_first: 1 });
    expect([...audit].sort()).toEqual(["asr_name", "asr_place", "asr_year"]);
  });

  it("writes a page where a record to fix first cannot be approved and nothing is preselected", async () => {
    const { run, page } = setup();
    const stored = await run();
    const html = page({ ...stored, audit: ["asr_name"] });
    const card = (id: string) =>
      new RegExp(`<section class="unit" data-id="${id}"[^]*?</section>`).exec(html)![0];
    expect(card("asr_name")).toMatch(/data-section="audit"[^]*Correct: matches the source/);
    expect(card("asr_year")).toMatch(/data-recommend="approve"[^]*Passes: accept/);
    expect(card("asr_number")).toMatch(/value="approve" disabled/);
    expect(card("asr_number")).toMatch(/Fix first[^]*did not find value &quot;1234567/);
    expect(card("asr_elig")).toMatch(/Needs you: read this one[^]*No outside check/);
    expect(card("asr_elig")).not.toContain("data-recommend");
    expect(html).toContain("Accept all 2 unflagged recommendations");
    expect(html).not.toMatch(/value="(approve|confirm)"[^>]*checked/);
  });
});

describe("the questions for the outside check", () => {
  it("get new pack numbers each time, so an answer never overwrites an earlier one", async () => {
    const { root, cache, run, page } = setup();
    const out = join(cache, "muse-check", "fict-alpha");
    const cli = createRequire(import.meta.url).resolve("tsx/cli");
    const ask = () => {
      const args = ["scripts/research/muse-check.ts", "--companies", "fict-alpha", "--dir", root];
      const { status, stderr } = spawnSync(process.execPath, [cli, ...args, "--cache", cache], {
        encoding: "utf8",
      });
      expect(status, stderr).toBe(0);
      const [pack = ""] = readdirSync(join(out, "packs"));
      const questions = readFileSync(join(out, "packs", pack), "utf8");
      const id = /\*\*(P\d+-\d+-[0-9a-f]{8})\*\* \| \w+ \| eligibility/.exec(questions)![1];
      expect(readFileSync(join(out, "INDEX.md"), "utf8")).toContain(`returns/${pack}`);
      return { pack, id };
    };
    const first = ask();
    expect(first.pack).toBe("P01.md");
    const text = JSON.stringify([{ id: first.id, verdict: "unclear", source_says: "<b>" }]);
    writeFileSync(
      join(out, "returns", first.pack),
      `P01-09-aaaaaaaa is odd\n\`\`\`json\n${text}\n\`\`\``,
    );
    const stored = await run();
    expect(stored.records.find((r) => r.id === "asr_elig")!.reason).toMatch(/says UNCLEAR/);
    // What could not be read is on the owner's page, not only in Claude's terminal.
    expect(page(stored)).toMatch(/1 outside answer\(s\) could not be counted[^]*P01-09-aaaaaaaa/);
    rmSync(join(out, "returns", first.pack));
    expect(ask().pack).toBe("P02.md");
    writeFileSync(join(out, "returns", "P07__gemini.md"), "[]");
    expect(ask().pack).toBe("P08.md");
  });
});

describe("applying a check (owner only; fictional records)", () => {
  it("says truthfully how each record was accepted", async () => {
    const { root, run, load } = setup();
    const stored = { ...(await run()), audit: ["asr_name"] };
    const file = exported(
      stored,
      { asr_name: "confirm", asr_year: "approve", asr_place: "approve", asr_elig: "approve" },
      ["asr_name", "asr_place", "asr_elig"],
    );
    const { approved } = applyDecisions(root, file, { ...OWNER, checked: stored });
    expect(approved.sort()).toEqual(["asr_elig", "asr_name", "asr_place", "asr_year"]);
    const facts = load().assertions;
    expect(
      facts.every((a) => a.verification === "proposed" || hasValidReview("assertion", a)),
    ).toBe(true);
    const basis = Object.fromEntries(facts.map((a) => [a.id, a.review?.basis]));
    const how = { rule: "check@1", batch: stored.batch };
    expect(basis).toMatchObject({
      asr_name: { ...how, kind: "owner_record" },
      asr_place: { ...how, kind: "owner_record" }, // opened, so looked at
      asr_year: { ...how, kind: "policy_clearance" }, // accepted because it passed
      asr_elig: { ...how, kind: "owner_judgement" },
    });
  });

  it("one wrong answer in the audit refuses every record that passed", async () => {
    const { root, run, load } = setup();
    const stored = await run();
    const choices = { ...AUDIT, asr_year: "wrong", asr_elig: "approve" } as const;
    const { approved, plan } = applyDecisions(root, exported(stored, choices), {
      ...OWNER,
      checked: stored,
    });
    expect(approved).toEqual(["asr_elig"]);
    expect(plan.held.map((d) => d.id).sort()).toEqual(["asr_name", "asr_place"]);
    expect(load().assertions.find((a) => a.id === "asr_year")!.verification).toBe("proposed");
  });

  it("does the same while an audited record is unanswered or its source was not opened", async () => {
    const { run, load } = setup();
    const stored = await run();
    const plan = (choices: Record<string, Choice>, opened?: string[]) =>
      planDecisions(load(), exported(stored, choices, opened), TODAY, { checked: stored });
    expect(plan(AUDIT).approve).toHaveLength(3);
    expect(plan({ asr_name: "confirm", asr_year: "confirm" }).approve).toEqual([]);
    expect(plan(AUDIT, ["asr_name", "asr_year"]).approve).toEqual([]);
  });

  it("refuses a record to fix first, whatever the file says", async () => {
    const { root, run, load } = setup();
    const stored = await run();
    const file = exported(stored, { ...AUDIT, asr_number: "approve" });
    const { plan } = applyDecisions(root, file, { ...OWNER, checked: stored });
    expect(plan.refused.map((d) => d.id)).toEqual(["asr_number"]);
    expect(load().assertions.find((a) => a.id === "asr_number")!.verification).toBe("proposed");
  });

  it("asks again about a decision of the owner's whose source was not opened", async () => {
    const { root, run } = setup();
    const stored = await run();
    const file = exported(stored, { asr_elig: "approve" }, []);
    const checked = { ...OWNER, checked: stored };
    expect(applyDecisions(root, file, checked).plan.unopened).toHaveLength(1);
    expect(applyDecisions(root, file, { ...checked, includeUnopened: true }).approved).toEqual([
      "asr_elig",
    ]);
  });

  it("holds a record back until the identity anchor it rests on is approved", async () => {
    const { run, load } = setup();
    const stored = await run();
    stored.records.find((r) => r.id === "asr_year")!.dependsOn = ["asr_elig"];
    const waiting = (choices: Record<string, Choice>, opened: string[], includeUnopened = false) =>
      planDecisions(load(), exported(stored, choices, opened), TODAY, {
        checked: stored,
        includeUnopened,
      }).waiting.map((d) => d.id);
    const all = Object.keys(AUDIT);
    expect(waiting(AUDIT, all)).toEqual(["asr_year"]);
    expect(waiting({ ...AUDIT, asr_elig: "reject" }, all)).toEqual(["asr_year"]);
    const both = { ...AUDIT, asr_elig: "approve" } as const;
    expect(waiting(both, all)).toEqual(["asr_year"]); // approved without opening its source
    expect(waiting(both, all, true)).toEqual([]);
    expect(waiting(both, [...all, "asr_elig"])).toEqual([]);
    // One that waits holds back what rests on it, also among those that were not opened.
    stored.records.find((r) => r.id === "asr_place")!.dependsOn = ["asr_year"];
    expect(waiting(AUDIT, all).sort()).toEqual(["asr_place", "asr_year"]);
    stored.records.find((r) => r.id === "asr_elig")!.dependsOn = ["asr_number"];
    expect(waiting(both, all, true).sort()).toEqual(["asr_elig", "asr_place", "asr_year"]);
  });

  it("does not count an audit answer about other content, or a record the check never saw", async () => {
    const { run, load } = setup();
    const stored = await run();
    const plan = (file: DecisionsFile, checked = stored) =>
      planDecisions(load(), file, TODAY, { checked });
    const file = exported(stored, AUDIT);
    if (file.version === 2) file.audit[0]!.hash = "0".repeat(64);
    expect(plan(file).approve).toEqual([]);
    const unseen = { ...stored, records: stored.records.filter((r) => r.id !== "asr_elig") };
    const elig = exported(stored, { asr_elig: "approve" });
    expect(plan(elig).approve).toHaveLength(1);
    expect(plan(elig, unseen).refused).toHaveLength(1);
  });

  it("refuses the page once anything it showed has changed", async () => {
    const { cache, file, load, run } = setup();
    const { batch } = await run();
    const again = () => confirmBatch(load(), storedCheck(cache, batch), cache);
    expect((await again()).batch).toBe(batch);

    // A record.
    const yaml = readFileSync(file, "utf8");
    writeFileSync(file, yaml.replace("value: 2019", "value: 2018"));
    await expect(again()).rejects.toThrow(/changed since the page was made .*asr_year/);
    writeFileSync(file, yaml);
    // A saved copy.
    writeFileSync(join(cache, "captures", "page.txt"), `${PAGE} `);
    await expect(again()).rejects.toThrow(/changed since the page was made/);
    writeFileSync(join(cache, "captures", "page.txt"), PAGE);
    // Another check that is still being written does not matter.
    writeFileSync(join(cache, "check", "a-half-written.json"), '{"format":');
    await again();
    expect(() => storedCheck(cache, "0".repeat(64))).toThrow(/Run candef check again/);
  });

  it("refuses an agent: no interactive terminal, or an agent's name", async () => {
    const { root, cache, file, run } = setup();
    const stored = await run();
    const before = readFileSync(file, "utf8");
    const decisions = exported(stored, AUDIT);
    const saved = join(cache, "decisions.json");
    writeFileSync(saved, JSON.stringify(decisions));
    const cli = createRequire(import.meta.url).resolve("tsx/cli");
    const args = ["pipeline/cli/candef.ts", "apply-decisions", saved, "--dir", root];
    const { status, stderr } = spawnSync(process.execPath, [cli, ...args, "--cache", cache], {
      encoding: "utf8",
      input: "Owner Name\napply\n",
    });
    expect(status).toBe(2);
    expect(stderr).toMatch(/owner-only and needs an interactive terminal/);
    expect(() =>
      applyDecisions(root, decisions, { ...OWNER, reviewer: "claude", checked: stored }),
    ).toThrow(/cannot sign/);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
