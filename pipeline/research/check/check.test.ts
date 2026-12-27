/**
 * The check on fictional data. The adversarial cases are the point: each seeds one mistake, and none
 * may pass.
 */
import { describe, expect, it } from "vitest";
import type { Corpus } from "../../../src/domain/schema/corpus";
import type { MigrationPlan } from "../../ingest/gov/migration";
import { rowLocator } from "../../ingest/gov/locators";
import type { VerificationReadFile } from "../verificationRead";
import {
  AUDIT_SIZE,
  auditSample,
  batchHash,
  type Check,
  type CheckedRecord,
  type CheckInputs,
} from "./check";
import {
  answersTo,
  check,
  corpus,
  DATASET,
  fact,
  grantAgreement,
  grantRow,
  ORG,
  round,
  source,
} from "./fixture.test-helpers";

const REG_PAGE =
  "<p>Corporate name: Fictional Alpha Inc. Corporation number: 1234567-8. Incorporated 2019-03-04. Ottawa, ON K1A 0B1</p>";
const PR_PAGE =
  "<p>OTTAWA, May 2, 2024 - Fictional Alpha raised US$12 million in a Series A led by Fictional Ventures.</p>";
const PAGES = { src_fict_reg: REG_PAGE, src_fict_pr: PR_PAGE };
const LOCATION = { city: "Ottawa", province: "ON", country: "CA" };

const byId = (rs: CheckedRecord[], id: string) => rs.find((r) => r.id === id)!;
/** The worst result of one check on a record. */
const outcome = (r: CheckedRecord, id: Check["check"]) => {
  const of = r.checks.filter((c) => c.check === id);
  return (of.find((c) => c.result !== "pass" && c.result !== "waived") ?? of[0])?.result;
};
const reasons = (r: CheckedRecord, id: Check["check"]) =>
  r.checks.filter((c) => c.check === id).flatMap((c) => c.reason);
/** Checks a corpus whose every claim an outside checker confirmed. */
const confirmed = (c: Corpus, over: Parameters<typeof check>[1] = {}) =>
  check(c, { pages: PAGES, answers: answersTo(c), ...over });

describe("sourced facts", () => {
  const base = () =>
    corpus({
      assertions: [
        fact("asr_name", "legal_name", "Fictional Alpha Inc.", "src_fict_reg"),
        fact(
          "asr_corp",
          "registry_id",
          { system: "corporations-canada", value: "1234567-8" },
          "src_fict_reg",
        ),
        fact("asr_year", "founded_year", 2019, "src_fict_reg"),
      ],
    });

  it("passes when the value is in the saved copy; an official copy needs no outside check", () => {
    const rs = check(base(), { pages: PAGES });
    for (const id of ["asr_name", "asr_corp", "asr_year"]) {
      const r = byId(rs, id);
      expect(r.result, `${id}: ${r.reason}`).toBe("passes");
      expect(r.values.every((v) => v.found && v.offset !== null)).toBe(true);
      expect(outcome(r, "outside")).toBe("waived");
      expect(r.sources[0]).toMatchObject({
        sourceId: "src_fict_reg",
        captureId: "cap_src_fict_reg",
        rawSha256: "a".repeat(64),
      });
    }
  });

  it("asks for an outside check when the copy is the company's own page", () => {
    const c = corpus({ assertions: [fact("asr_year", "founded_year", 2019, "src_fict_pr")] });
    const pages = { src_fict_pr: "<p>Fictional Alpha was founded in 2019.</p>" };
    const open = check(c, { pages })[0]!;
    expect(open.result).toBe("fix_first");
    expect(open.reason).toMatch(/No outside check has confirmed it yet/);
    expect(confirmed(c, { pages })[0]!.result).toBe("passes");
  });

  it("checks a stated total stored as { money: { amount, currency, asStated } }", () => {
    const money = (asStated: string) => ({
      money: { amount: "40000000", currency: "USD", disclosure: "disclosed", asStated },
    });
    const c = corpus({
      assertions: [
        fact("asr_total", "total_raised_as_stated", money("US$40 million"), "src_fict_reg"),
      ],
    });
    const run = (page: string) => check(c, { pages: { src_fict_reg: page } })[0]!;
    const ok = run("<p>The company has raised US$40 million to date.</p>");
    expect(outcome(ok, "value")).toBe("pass");
    expect(ok.values[0]!.kind).toBe("money");
    // The amount must really be in the copy.
    expect(outcome(run("<p>The company has raised US$25 million.</p>"), "value")).toBe("fix_first");
  });

  it("fails when the value is not in the copy, even if the source is right", () => {
    const page = REG_PAGE.replace("1234567-8", "7654321-0");
    const r = byId(check(base(), { pages: { src_fict_reg: page } }), "asr_corp");
    expect(r.result).toBe("fix_first");
    expect(outcome(r, "value")).toBe("fix_first");
  });

  it("does not let an outside answer replace a value code cannot find: the owner has to look", () => {
    const r = byId(
      confirmed(base(), { pages: { src_fict_reg: "<p>Nothing here.</p>" } }),
      "asr_corp",
    );
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(r.reason).toMatch(/did not find .* but the outside check did/);
  });

  it("does not use a copy without permission, or one the evidence does not name", () => {
    const c = base();
    c.sources[0] = source("src_fict_reg", {
      permissions: { ...c.sources[0]!.permissions!, capture: "unknown" },
    });
    let r = byId(check(c, { pages: PAGES }), "asr_name");
    expect(outcome(r, "value")).toBe("fix_first");
    expect(r.reason).toMatch(/capture permission unknown/);
    const d = base();
    d.assertions[0]!.evidence[0]!.captureId = null;
    r = byId(check(d, { pages: PAGES }), "asr_name");
    expect(outcome(r, "value")).toBe("fix_first");
    expect(r.reason).toMatch(/does not name the saved copy that exists/);
  });

  it("says so when the saved copy itself cannot be read here", () => {
    expect(byId(check(base()), "asr_name").reason).toMatch(
      /missing on this computer or was changed/,
    );
  });

  it("asks for an outside check when a second source was not read, or does not hold the value", () => {
    const c = base();
    c.assertions = [c.assertions[0]!];
    c.assertions[0]!.evidence.push(
      ...fact("x", "legal_name", "", "src_fict_pr").evidence, // names the company without "Inc."
    );
    const run = (page: string, over: Parameters<typeof check>[1] = {}) =>
      check(c, { pages: { ...PAGES, src_fict_pr: page }, ...over })[0]!;
    expect(run("Fictional Alpha Inc. raised money.").result).toBe("passes");
    const silent = run("<p>Fictional Alfa raised money.</p>");
    expect(silent.result).toBe("fix_first");
    expect(silent.reason).toMatch(/No outside check/);
    expect(reasons(silent, "value")[0]).toMatch(/Not seen in .*src_fict_pr: it does not hold/);
    c.sources[1]!.permissions!.capture = "denied";
    const unread = run("Fictional Alpha Inc. raised money.");
    expect(unread.result).toBe("fix_first");
    expect(reasons(unread, "value")[0]).toMatch(/src_fict_pr: capture permission denied/);
    expect(run("", { answers: answersTo(c) }).result).toBe("passes");
  });

  it("lets an official page settle a name or a year alone, but not an amount", () => {
    const total = {
      money: {
        amount: "40000000",
        currency: "USD",
        disclosure: "disclosed",
        asStated: "US$40 million",
      },
    };
    const c = corpus({
      assertions: [fact("asr_t", "total_raised_as_stated", total, "src_fict_reg")],
    });
    const pages = { src_fict_reg: "Fictional Alpha has raised US$40 million." };
    expect(outcome(check(c, { pages })[0]!, "outside")).toBe("unanswered");
    expect(confirmed(c, { pages })[0]!.result).toBe("passes");
  });

  it("always leaves ownership, acquisitions and name history to the owner", () => {
    const c = base();
    c.assertions.push(
      fact("asr_old", "legal_name", "Fictional Alpha Inc.", "src_fict_reg", { validTo: "2021" }),
      fact("asr_parent", "subsidiary_of", { orgId: "org_x" }, "src_fict_reg"),
    );
    c.acquisitions.push({
      ...fact("acq_fict", "website", null, "src_fict_reg"),
      acquirerId: "org_fict_vc",
      targetId: ORG,
      history: [{ state: "closed", date: "2024-01-01" }],
      consideration: { amount: null, currency: "CAD", disclosure: "undisclosed", asStated: "" },
    } as never);
    const rs = confirmed(c);
    expect(byId(rs, "asr_name").reason).toMatch(/more than one legal name/);
    expect(byId(rs, "asr_old").reason).toMatch(/more than one legal name/);
    expect(byId(rs, "asr_parent").reason).toMatch(/Who owns whom/);
    expect(byId(rs, "acq_fict").reason).toMatch(/An acquisition is always your decision/);
    for (const id of ["asr_name", "asr_old", "asr_parent", "acq_fict"])
      expect(byId(rs, id).result, id).toBe("needs_you");
    c.assertions = c.assertions.filter((a) => a.id !== "asr_name");
    expect(byId(confirmed(c), "asr_old").reason).toMatch(/more than one legal name/);
  });

  it("sends back an impossible founding year, and asks about evidence older than the company", () => {
    const run = (year: number, publishedOn: string | null) => {
      const c = corpus({ assertions: [fact("asr_year", "founded_year", year, "src_fict_reg")] });
      c.sources[0]!.publishedOn = publishedOn;
      const page = `Fictional Alpha was founded in ${year}.`;
      return confirmed(c, { pages: { src_fict_reg: page } })[0]!;
    };
    expect(run(2019, "2020-01-01").result).toBe("passes");
    expect(run(2019, "2018-01-01").reason).toMatch(/older than the company's founding year 2019/);
    expect(run(2019, "2018-01-01").result).toBe("needs_you");
    expect(run(2027, null).result).toBe("fix_first");
    expect(run(1799, null).reason).toMatch(/out of range/);
  });

  it("gives a T3 source, anchors, assessments, structure and interpretation to the owner", () => {
    const c = base();
    c.sources.push(source("src_fict_news", { kind: "news", tier: "T3" }));
    c.assertions.push(
      fact("asr_news", "founded_year", 2018, "src_fict_news"),
      fact("asr_bn", "registry_id", { system: "cra-bn", value: "123456789" }, "src_fict_reg"),
      fact("asr_ops", "operations_location", { ...LOCATION, postalCode: "K1A" }, "src_fict_reg"),
      fact("asr_elig", "eligibility", { decision: "included", rationale: "x" }, "src_fict_reg"),
      fact("asr_parent", "subsidiary_of", { orgId: "org_x" }, "src_fict_reg"),
      fact("asr_desc", "description", "Fictional robots", "src_fict_pr", {
        epistemic: "analyst_interpretation",
      }),
    );
    const rs = confirmed(c);
    for (const id of ["asr_news", "asr_bn", "asr_ops", "asr_elig", "asr_parent", "asr_desc"])
      expect(byId(rs, id).result, id).toBe("needs_you");
    expect(byId(rs, "asr_bn").reason).toMatch(/identity anchor/);
    expect(byId(rs, "asr_news").reason).toMatch(/secondary source/);
    // Recommended only when nothing speaks against it: the BN is not on the page.
    expect(byId(rs, "asr_ops").recommended, byId(rs, "asr_ops").reason).toBe(true);
    expect(byId(rs, "asr_elig").recommended).toBe(true);
    expect(byId(rs, "asr_bn").recommended).toBe(false);
    expect(byId(rs, "asr_parent").recommended).toBe(false);
    // "No objection" without anybody having looked is not a recommendation.
    expect(byId(check(c, { pages: PAGES }), "asr_elig").recommended).toBe(false);
  });

  it("fails when another CANDEF record disagrees (a dispute)", () => {
    const c = base();
    c.assertions.push(fact("asr_year2", "founded_year", 2018, "src_fict_reg"));
    const r = byId(confirmed(c), "asr_year");
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(outcome(r, "conflict")).toBe("needs_you");
  });
});

describe("the right company", () => {
  const registry = (name: string) => `Corporate name: ${name} Status: Active. Number: 1234567-8`;
  const corp = { system: "corporations-canada", value: "1234567-8" };

  it("does not take a page about another corporation (a predecessor) as this company's", () => {
    const c = corpus({ assertions: [fact("asr_reg", "registry_id", corp, "src_fict_reg")] });
    const run = (name: string) => check(c, { pages: { src_fict_reg: registry(name) } })[0]!;
    expect(run("Fictional Alpha Inc.").result).toBe("passes");
    expect(run("Fictional Alpha Inc. Alpha Fictif Inc.").result).toBe("passes");
    const other = run("Fictional Alpha Sonar Systems Inc.");
    expect(other.result).toBe("needs_you");
    expect(reasons(other, "company")[0]).toMatch(/not a recorded name of this company/);
  });

  it("tells Inc. from Ltd.: as a value, and as the company of a page", () => {
    const name = fact("asr_name", "legal_name", "Fictional Alpha Ltd.", "src_fict_reg");
    const number = fact("asr_reg", "registry_id", corp, "src_fict_reg");
    const rs = check(corpus({ assertions: [name, number] }), {
      pages: { src_fict_reg: registry("Fictional Alpha Inc.") },
    });
    expect(byId(rs, "asr_name").result).toBe("fix_first");
    expect(byId(rs, "asr_reg").result).toBe("needs_you");
  });

  it("does not let a proposed name vouch for itself", () => {
    const c = corpus({ assertions: [fact("asr_n", "legal_name", "Beta Corp.", "src_fict_reg")] });
    const r = check(c, { pages: { src_fict_reg: registry("Beta Corp.") } })[0]!;
    expect(outcome(r, "value")).toBe("pass");
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
  });

  it("lets a record rest on a proposed name only until that name is approved", () => {
    const name = fact("asr_n", "legal_name", "Beta Corp.", "src_fict_reg");
    const number = fact("asr_reg", "registry_id", corp, "src_fict_reg");
    const run = () =>
      byId(
        check(corpus({ assertions: [name, number] }), {
          pages: { src_fict_reg: registry("Beta Corp.") },
        }),
        "asr_reg",
      );
    expect(run()).toMatchObject({ result: "passes", dependsOn: ["asr_n"] });
    name.verification = "verified";
    expect(run()).toMatchObject({ result: "passes", dependsOn: [] });
  });

  it("asks the owner when the page holding the value does not name the company", () => {
    const c = corpus({
      assertions: [fact("asr_city", "hq_location", LOCATION, "src_fict_pr")],
    });
    const run = (page: string) => confirmed(c, { pages: { src_fict_pr: page } })[0]!;
    expect(run("Other Corp opened an office in Ottawa, ON.").result).toBe("needs_you");
    expect(run("Fictional Alpha is based in Ottawa, ON.").result).toBe("passes");
    // The company's own website need not repeat its name.
    c.assertions.push(
      fact("asr_site", "website", "https://example.invalid", "src_fict_pr", {
        verification: "verified",
      }),
    );
    const own = "We are based in Ottawa, ON.";
    expect(run(own)).toMatchObject({ result: "passes", dependsOn: [] });
    c.assertions[1]!.verification = "proposed";
    expect(run(own).dependsOn).toEqual(["asr_site"]);
  });
});

describe("owner rulings on evidence", () => {
  const cited = (
    predicate: "founded_year" | "operations_location",
    value: unknown,
    locator: string,
  ) => {
    const a = fact("asr_x", predicate, value, "src_fict_reg");
    a.evidence[0]!.locator = locator;
    return confirmed(corpus({ assertions: [a] }))[0]!;
  };
  it("gives a founding year taken only from an incorporation date to the owner (P-62)", () => {
    for (const locator of [
      "overview, governing legislation date",
      "overview, certificate of incorporation",
      "corporate information (incorporated under the CBCA on March 4, 2019)",
    ]) {
      const r = cited("founded_year", 2019, locator);
      expect(r, locator).toMatchObject({ result: "needs_you", recommended: false });
      expect(r.reason).toMatch(/P-62/);
    }
    expect(cited("founded_year", 2019, "our story").result).toBe("passes");
  });
  it("gives a location taken only from a registered office or a dateline to the owner (P-63)", () => {
    expect(cited("operations_location", LOCATION, "registered office address").reason).toMatch(
      /P-63/,
    );
    expect(cited("operations_location", LOCATION, "dateline")).toMatchObject({
      result: "needs_you",
    });
    expect(cited("operations_location", LOCATION, "contact page").result).toBe("passes");
  });
});

describe("dataset rows as evidence of a fact", () => {
  const GRANTS = "src_06a51c1749c5";
  const locator = "ref_number=FICT-G1;amendment_number=0 (recipient_legal_name, recipient_city)";
  const cite = { sourceId: GRANTS, locator, locatorQuality: "metadata" as const };
  const run = (
    predicate: Parameters<typeof fact>[1],
    value: unknown,
    row: Record<string, string> = {},
    others: Corpus["assertions"] = [],
  ) => {
    const a = fact("asr_x", predicate, value, "src_fict_reg", { evidence: [cite] });
    const c = corpus({ assertions: [a, ...others] });
    c.sources.push(source(GRANTS, { kind: "gov_dataset", captures: [] }));
    const cells = { ...grantRow(row), recipient_city: "Montreal|Montréal" };
    return byId(check(c, { rows: [cells] }), "asr_x");
  };

  const anchor = (verification: "proposed" | "verified", value = "123456789") =>
    fact("asr_bn", "registry_id", { system: "cra-bn", value }, "src_fict_reg", { verification });

  it("finds a name, a business number and a place in the cited row", () => {
    const name = run("legal_name", "Fictional Alpha Incorporated", {}, [anchor("verified")]);
    expect(name).toMatchObject({ result: "passes", dependsOn: [] });
    const bn = run("registry_id", { system: "cra-bn", value: "123456789" });
    expect(bn).toMatchObject({ result: "needs_you", recommended: true });
    const place = { city: "Montréal", postalCode: "K1A" };
    expect(run("operations_location", place).recommended).toBe(true);
    // The area that government rows will be matched by has to be on the row.
    const elsewhere = run("operations_location", { ...place, postalCode: "H2Y" });
    expect(elsewhere.recommended).toBe(false);
    expect(elsewhere.reason).toMatch(/postal area "H2Y"/);
  });
  it("reads the federal corporations file as well", () => {
    const cite = {
      sourceId: "src_172c3a6916b7",
      locator: "corporation_number=12345678 (Business number (BN))",
      locatorQuality: "metadata" as const,
    };
    const a = fact("asr_x", "registry_id", { system: "cra-bn", value: "123456789" }, "s", {
      evidence: [cite],
    });
    const c = corpus({ assertions: [a] });
    c.sources.push(source(cite.sourceId, { kind: "gov_dataset", captures: [] }));
    const corporation = {
      names: ["FICTIONAL ALPHA INC."],
      businessNumber: "123456789",
      corporationNumber: "12345678",
      cities: ["Ottawa"],
      province: "ON",
      postalCode: "K1A 0B1",
    };
    const run = (over: Partial<typeof corporation>) => {
      const corporations = new Map([["12345678", { ...corporation, ...over }]]);
      const govRows = { contracts: new Map(), grants: new Map(), corporations };
      return check(c, { govRows })[0]!;
    };
    expect(run({}).recommended, run({}).reason).toBe(true);
    expect(run({ businessNumber: "987654321" }).recommended).toBe(false);
    expect(run({ names: ["OTHER INC."] }).reason).toMatch(/not a recorded name of this company/);
  });
  it("does not take a row for this company's by its name alone", () => {
    const place = { city: "Montréal" };
    const alone = run("operations_location", place);
    expect(alone).toMatchObject({ result: "needs_you", recommended: false });
    expect(alone.reason).toMatch(/by name only/);
    const stranger = run("operations_location", place, {}, [anchor("verified", "987654321")]);
    expect(stranger.result).toBe("needs_you");
    expect(stranger.reason).toMatch(/BN 123456789 differs/);
    expect(run("operations_location", place, {}, [anchor("verified")]).result).toBe("passes");
    expect(run("operations_location", place, {}, [anchor("proposed")])).toMatchObject({
      result: "passes",
      dependsOn: ["asr_bn"],
    });
    // Another number than the company's own is no reason to recommend it as an anchor.
    const bn = { system: "cra-bn", value: "123456789" };
    expect(run("registry_id", bn, {}, [anchor("verified", "987654321")]).recommended).toBe(false);
  });
  it("needs every cited row that speaks of the value to agree", () => {
    const a = fact("asr_x", "legal_name", "Fictional Alpha Inc.", "src_fict_reg");
    const second = { ...cite, locator: locator.replace("G1", "G2") };
    a.evidence = [cite, second];
    const c = corpus({ assertions: [a, anchor("verified")] });
    c.sources.push(source(GRANTS, { kind: "gov_dataset", captures: [] }));
    const run = (name: string) =>
      byId(
        check(c, {
          rows: [grantRow(), grantRow({ ref_number: "FICT-G2", recipient_legal_name: name })],
        }),
        "asr_x",
      );
    expect(run("Fictional Alpha Inc.").result).toBe("passes");
    expect(outcome(run("Fictional Beta Inc."), "value")).toBe("fix_first");
  });
  it("catches another name, another legal element and another number", () => {
    expect(run("legal_name", "Fictional Alfa Inc.").result).toBe("fix_first");
    expect(run("legal_name", "Fictional Alpha Ltd.").result).not.toBe("passes");
    const bn = run("registry_id", { system: "cra-bn", value: "987654321" });
    expect(bn.recommended).toBe(false);
  });
});

describe("financing rounds", () => {
  const c = () => corpus({ rounds: [round("fin_fict_a", "src_fict_pr")] });
  const run = (over: Parameters<typeof check>[1] = {}) => confirmed(c(), over)[0]!;
  const page = (from: string, to: string) => ({
    pages: { src_fict_pr: PR_PAGE.replace(from, to) },
  });

  it("needs the date, amount with currency, label and every participant in the copy", () => {
    const r = run();
    expect(r.result, r.reason).toBe("passes");
    expect(r.values.map((v) => v.part)).toEqual([
      "label",
      "fin_fict_a_d1 date",
      "fin_fict_a_d1 amount",
      "participant 0 (lead)",
    ]);
  });
  it.each([
    ["a wrong amount", "US$12", "US$21", /amount/],
    ["a wrong currency", "US$12", "CA$12", /amount/],
    ["a wrong year", "2024", "2023", /date/],
    ["another investor", "Fictional Ventures", "Fictional Capital", /participant/],
  ])("catches %s", (_, from, to, reason) => {
    const r = check(c(), page(from, to))[0]!;
    expect(r.result).toBe("fix_first");
    expect(reasons(r, "value")[0]).toMatch(reason);
    // Even an outside checker who agrees with us does not make it pass.
    expect(run(page(from, to)).result).toBe("needs_you");
  });
  it("needs an answer to every claim: the round, its amount and its investors", () => {
    const all = [...answersTo(c())];
    expect(all).toHaveLength(3);
    const r = run({ answers: new Map(all.slice(1)) });
    expect(r.result).toBe("fix_first");
    expect(r.reason).toMatch(/2 of 3/);
  });
  it("gives a possible duplicate round to the owner", () => {
    const twin = round("fin_fict_b", "src_fict_pr");
    twin.disclosures[0]!.date = "2024-06";
    const r = byId(confirmed(corpus({ rounds: [...c().rounds, twin] })), "fin_fict_a");
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(r.reason).toMatch(/Possible duplicate: fin_fict_b/);
  });
  it("asks the owner when the stated amount names two currencies", () => {
    const r = c();
    r.rounds[0]!.disclosures[0]!.amount.asStated = "US$12 million (C$16 million)";
    const pages = { src_fict_pr: PR_PAGE.replace("US$12 million", "US$12 million (C$16 million)") };
    expect(confirmed(r, { pages })[0]!.reason).toMatch(/name different currencies/);
  });
  it("needs an outside answer even when an official page holds the whole round", () => {
    const official = corpus({ rounds: [round("fin_fict_a", "src_fict_reg")] });
    // A year alone is a kind of value an official page settles for a fact.
    const r = official.rounds[0]!;
    r.disclosures = [];
    const pages = { src_fict_reg: PR_PAGE };
    expect(outcome(check(official, { pages })[0]!, "outside")).toBe("unanswered");
    expect(confirmed(official, { pages })[0]!.result).toBe("passes");
  });
  it("sends back a round that says nothing code could look up", () => {
    const r = c();
    Object.assign(r.rounds[0]!, { roundLabelAsStated: null, disclosures: [], participations: [] });
    const empty = confirmed(r)[0]!;
    expect(empty.result).toBe("fix_first");
    expect(empty.reason).toMatch(/no label, disclosure or participant/);
  });
  it("sends a malformed round back", () => {
    const r = c();
    r.rounds[0]!.disclosures[0]!.date = "2099-01-01";
    expect(outcome(confirmed(r)[0]!, "sane")).toBe("fix_first");
  });
});

describe("the outside check", () => {
  const c = corpus({ assertions: [fact("asr_year", "founded_year", 2019, "src_fict_pr")] });
  const pages = { src_fict_pr: "<p>Fictional Alpha was founded in 2019.</p>" };
  const wrong = { counts: "objection", verdict: "WRONG", says: "founded in 2018" } as const;
  const run = (answers: CheckInputs["answers"], corpusNow = c) =>
    check(corpusNow, { pages, answers })[0]!;

  it("never passes a record an outside checker calls wrong", () => {
    const r = run(answersTo(c, wrong));
    expect(r.result).toBe("fix_first");
    expect(r.reason).toMatch(/Muse says WRONG .*founded in 2018/);
  });
  it("shows the owner two outside answers that differ, instead of counting the one that agrees", () => {
    const [[code, [yes]]] = [...answersTo(c)] as [[string, [never]]];
    const [no] = [...answersTo(c, { ...wrong, tool: "gemini" }).values()][0]!;
    const r = run(new Map([[code, [yes, no!]]]));
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(r.reason).toMatch(/Another outside answer confirms it/);
  });
  it("lets an official record outrank an AI, but shows the owner the difference", () => {
    const d = corpus({
      assertions: [fact("asr_name", "legal_name", "Fictional Alpha Inc.", "src_fict_reg")],
    });
    const r = check(d, { pages: PAGES, answers: answersTo(d, wrong) })[0]!;
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(r.reason).toMatch(/outranks an AI answer/);
  });
  it("does not count an answer that could not check, or one about an older version", () => {
    const unread = { counts: "none", verdict: "UNREACHABLE" } as const;
    expect(run(answersTo(c, unread)).result).toBe("fix_first");
    const edited = structuredClone(c);
    edited.assertions[0]!.evidence[0]!.locator = "another paragraph";
    expect(run(answersTo(c)).result).toBe("passes");
    expect(run(answersTo(c), edited).result).toBe("fix_first");
  });
});

describe("one-time reads of pages that may not be copied (P-61)", () => {
  it("accepts a read of this version of the record, and no other", () => {
    const c = corpus({
      sources: [source("src_nocopy", { tier: "T2", permissions: { capture: "denied" } as never })],
      assertions: [fact("asr_year", "founded_year", 2015, "src_nocopy")],
    });
    const answers = answersTo(c);
    const run = (hash: string, named = "Fictional Alpha") => {
      const parts = [
        { part: "value", kind: "year" as const, value: "2015", found: true, offset: 5 },
      ];
      const read = {
        format: "candef-verification-read",
        sourceId: "src_nocopy",
        readAt: "2026-10-20T00:00:00Z",
        entityNamed: { [ORG]: named },
        records: { asr_year: { hash, parts } },
      } as unknown as VerificationReadFile;
      return check(c, { answers, reads: new Map([["src_nocopy", read]]) })[0]!;
    };
    const { hash } = check(c)[0]!;
    expect(run(hash).result).toBe("passes");
    expect(reasons(run(hash), "value")[0]).toMatch(/one-time read/);
    expect(outcome(run("f".repeat(64)), "value")).not.toBe("pass");
    // The page carries a name that is not, or no longer, one of the company's.
    expect(run(hash, "Beta Corp.")).toMatchObject({ result: "needs_you", recommended: false });
    expect(check(c)[0]!.reason).toMatch(/capture permission denied/);
  });
});

describe("government agreements", () => {
  const withAnchor = (verification: "proposed" | "verified") =>
    fact("asr_bn", "registry_id", { system: "cra-bn", value: "123456789" }, "src_fict_reg", {
      verification,
    });
  const area = fact(
    "asr_ops",
    "operations_location",
    { ...LOCATION, postalCode: "K1A 0B1" },
    "src_fict_reg",
    { verification: "verified" },
  );
  const name = fact("asr_name", "legal_name", "Fictional Alpha Inc.", "src_fict_reg");
  const run = (
    g: ReturnType<typeof grantAgreement>,
    assertions: Corpus["assertions"],
    over: Parameters<typeof check>[1],
    others: Corpus["agreements"] = [],
  ) => byId(check(corpus({ agreements: [g, ...others], assertions }), over), g.id);
  const planned = (
    change: Partial<MigrationPlan["changes"][number]>,
    replacements: MigrationPlan["replacements"] = [],
  ): MigrationPlan => ({
    version: 1,
    inputHash: "x",
    hash: "y",
    changes: [
      {
        oldIds: ["agr_tbs_g_fict1"],
        newIds: [],
        action: "update",
        fields: ["id"],
        reason: "",
        blocked: false,
        beforeHashes: {},
        afterHashes: {},
        ...change,
      },
    ],
    replacements,
    aliases: [],
    reviewedIds: [],
    cases: [],
  });

  it("rests on a proposed BN anchor until the anchor is approved", () => {
    const row = grantRow();
    const g = grantAgreement(row);
    const waiting = run(g, [withAnchor("proposed")], { rows: [row] });
    expect(waiting.result, waiting.reason).toBe("passes");
    expect(waiting.dependsOn).toEqual(["asr_bn"]);
    const r = run(g, [withAnchor("verified")], { rows: [row] });
    expect(r.result, r.reason).toBe("passes");
    expect(r.dependsOn).toEqual([]);
  });
  it("does not accept a row by name only, or one with another business number", () => {
    const row = grantRow({ recipient_business_number: "", recipient_postal_code: "M5V 1A1" });
    let r = run(grantAgreement(row), [withAnchor("verified")], { rows: [row] });
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(reasons(r, "company")[0]).toMatch(/name only/);
    // A company of the same name: every value is right, but it is somebody else's row.
    const other = grantRow({ recipient_business_number: "987654321RC0001" });
    r = run(grantAgreement(other), [withAnchor("verified")], { rows: [other] });
    expect(r).toMatchObject({ result: "needs_you", recommended: false });
    expect(reasons(r, "company")[0]).toMatch(/differs/);
  });
  it("accepts name plus an approved postal-area anchor, unless the legal element differs", () => {
    const row = grantRow({ recipient_business_number: "" });
    expect(run(grantAgreement(row), [area, name], { rows: [row] }).result).toBe("passes");
    const ltd = grantRow({
      recipient_business_number: "",
      recipient_legal_name: "Fictional Alpha Ltd.",
      ref_number: "FICT-G1",
    });
    const g = grantAgreement(ltd);
    // legalFormRisks reads the registered datasets.
    g.evidence.push({ ...g.evidence[0]!, sourceId: "src_06a51c1749c5" });
    const r = run(g, [area, name], { rows: [ltd] });
    expect(r.result).not.toBe("passes");
    expect(reasons(r, "company")[0]).toMatch(/different legal element/);
  });
  it("waits for a proposed name that ties the row to the company with a postal area", () => {
    const row = grantRow({ recipient_business_number: "", recipient_legal_name: "Beta Corp." });
    const beta = fact("asr_name", "legal_name", "Beta Corp.", "src_fict_reg");
    const r = run(grantAgreement(row), [area, beta], { rows: [row] });
    expect(r).toMatchObject({ result: "passes", dependsOn: ["asr_name"] });
  });
  it("does not fall back to name and postal area when the BN field holds an invalid number", () => {
    // Real case: a 10-digit BN field on a row whose name and postal area match the company.
    const row = grantRow({ recipient_business_number: "1163747141" });
    const r = run(grantAgreement(row), [area, name, withAnchor("verified")], { rows: [row] });
    expect(r.result).toBe("needs_you");
    expect(reasons(r, "company")[0]).toMatch(/not a valid business number/);
  });
  it("fails when a recorded value differs from the row, and on a pending migration", () => {
    const row = grantRow();
    const g = grantAgreement(row);
    g.disclosureRows[0]!.totalValue = "1";
    const plan = planned({ newIds: [g.id], fields: ["evidence"] }, [grantAgreement(row)]);
    const r = run(g, [withAnchor("verified")], { rows: [row], plan });
    expect(outcome(r, "value")).toBe("fix_first");
    expect(reasons(r, "conflict")[0]).toMatch(/pending migration update/);
    expect(r.result).toBe("fix_first");
  });
  it("gives candidate and missing components to the owner instead of asking for another apply", () => {
    const row = grantRow();
    for (const action of ["candidate", "missing"] as const) {
      const r = run(grantAgreement(row), [withAnchor("verified")], {
        rows: [row],
        plan: planned({ action }),
      });
      expect(r).toMatchObject({ result: "needs_you", recommended: false });
      const [reason] = reasons(r, "conflict");
      expect(reason).toMatch(action === "candidate" ? /reconciliation candidate/ : /missing/);
      expect(reason).not.toMatch(/apply the reviewed migration/);
    }
  });
  it("fails on a duplicate-number case and on a wrong party name", () => {
    const row = grantRow();
    const g = grantAgreement(row);
    const twin = grantAgreement(grantRow({ ref_number: "FICT-G2" }), "agr_tbs_g_fict2");
    let r = run(g, [withAnchor("verified")], { rows: [row] }, [twin]);
    expect(r.result).toBe("needs_you");
    expect(reasons(r, "conflict")[0]).toMatch(/duplicate-number/);
    const named = grantAgreement(row);
    named.parties[1]!.reportedName = "Fictional Alpha Incorporated";
    r = run(named, [withAnchor("verified")], { rows: [row] });
    expect(outcome(r, "value")).toBe("fix_first");
  });
  it("sends back an agreement of another family, or without exactly one party per role", () => {
    const row = grantRow();
    const g = grantAgreement(row);
    const again = (over: Partial<typeof g>) =>
      run({ ...g, ...over }, [withAnchor("verified")], { rows: [row] });
    expect(again({}).result).toBe("passes");
    const family = again({ family: "procurement" });
    expect(outcome(family, "value")).toBe("fix_first");
    expect(family.reason).toMatch(/Family procurement does not fit/);
    const [funder, recipient] = g.parties;
    const two = again({ parties: [funder!, { ...funder!, orgId: "org_fict_vc" }, recipient!] });
    expect(two.reason).toMatch(/Needs exactly one funder/);
  });
  it("gives a hand-merged agreement and a blocked migration to the owner", () => {
    const rows = [grantRow(), grantRow({ ref_number: "FICT-G2" })];
    const merged = grantAgreement(rows[0]!);
    merged.evidence.push({ ...merged.evidence[0]!, locator: rowLocator("grants", rows[1]!) });
    const r = run(merged, [withAnchor("verified")], { rows });
    expect(reasons(r, "conflict")[0]).toMatch(/hand-merged record \(2 references\)/);
    const plan = planned({ action: "unchanged", blocked: true });
    const blocked = run(grantAgreement(rows[0]!), [withAnchor("verified")], { rows, plan });
    expect(blocked).toMatchObject({ result: "needs_you", recommended: false });
    expect(blocked.reason).toMatch(/component is blocked/);
  });
  it("binds evidence to the registered dataset source", () => {
    const row = grantRow();
    const g = grantAgreement(row);
    g.evidence[0]!.sourceId = "src_fict_reg";
    expect(outcome(run(g, [withAnchor("verified")], { rows: [row] }), "value")).toBe("fix_first");
    expect(g.evidence[0]!.locator).toBe(rowLocator("grants", row));
    expect(DATASET).toBe("src_fict_grants");
  });
  it("checks nothing when the dataset files are missing", () => {
    const r = run(grantAgreement(grantRow()), [withAnchor("verified")], { govRows: null });
    expect(r.result).toBe("fix_first");
  });
});

describe("the batch", () => {
  it("has another hash as soon as a record, a result or an answer changes", () => {
    const c = corpus({
      assertions: [fact("asr_year", "founded_year", 2019, "src_fict_pr")],
    });
    const pages = { src_fict_pr: "<p>Fictional Alpha was founded in 2019.</p>" };
    const hash = (over: Parameters<typeof check>[1]) => batchHash(check(c, over));
    expect(hash({ pages })).toBe(hash({ pages }));
    expect(hash({ pages })).not.toBe(hash({ pages, answers: answersTo(c) }));
    expect(hash({ pages })).not.toBe(hash({}));
  });

  const passed = (id: string, kind: CheckedRecord["kind"]) =>
    ({ id, kind, result: "passes" }) as CheckedRecord;
  const many = [
    ...Array.from({ length: 40 }, (_, i) => passed(`agr_${i}`, "agreement")),
    ...Array.from({ length: 6 }, (_, i) => passed(`asr_${i}`, "assertion")),
    passed("fin_small", "round"),
    passed("fin_big", "round"),
    { ...passed("asr_flagged", "assertion"), result: "needs_you" as const },
  ];
  const amounts = corpus({ rounds: [round("fin_small", "s"), round("fin_big", "s")] });
  amounts.rounds[1]!.disclosures[0]!.amount.amount = "90000000";

  it("draws 10 records that passed: the largest amount, then all kinds in turn, set by the hash", () => {
    const sample = auditSample(many, amounts, "a".repeat(64));
    expect(sample).toHaveLength(AUDIT_SIZE);
    expect(sample[0]).toBe("fin_big");
    expect(sample.filter((id) => id.startsWith("asr_")).length).toBeGreaterThanOrEqual(3);
    expect(sample).not.toContain("asr_flagged");
    expect(auditSample([...many].reverse(), amounts, "a".repeat(64))).toEqual(sample);
    expect(auditSample(many, amounts, "b".repeat(64))).not.toEqual(sample);
    expect(auditSample([], amounts, "a".repeat(64))).toEqual([]);
  });
});
