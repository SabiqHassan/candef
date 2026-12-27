/** Reading outside answers. Every company, claim and page here is fictional. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAnswers, readAnswer } from "./answers";

const answer = (over: Record<string, unknown> = {}) => ({
  id: "P01-01-1a2b3c4d",
  verdict: "CONFIRMED",
  source_says: "founded in 2019",
  correct_value: null,
  listed_source_opened: true,
  listed_source_supports: true,
  urls_opened: ["https://alpha.example/about"],
  quote: "since 2019",
  confidence: "high",
  note: "",
  ...over,
});
const block = (value: unknown) => "```json\n" + JSON.stringify(value, null, 2) + "\n```\n";
const counted = (over: Record<string, unknown>) =>
  readAnswer(block([answer(over)]), "Muse").answers.map((a) => a.answer.counts);

describe("what counts as an outside confirmation", () => {
  it("needs CONFIRMED, the listed source opened and supporting, and a page that was opened", () => {
    expect(counted({})).toEqual(["confirmed"]);
    expect(counted({ listed_source_opened: false })).toEqual(["none"]);
    expect(counted({ urls_opened: [] })).toEqual(["none"]);
    expect(counted({ urls_opened: ["from memory"] })).toEqual(["none"]);
    expect(counted({ listed_source_supports: null })).toEqual(["none"]);
    // "Another page says it, the listed one does not": our citation is wrong.
    expect(counted({ listed_source_supports: false })).toEqual(["objection"]);
  });
  it("reads every other verdict as a disagreement, except a page it could not reach", () => {
    for (const verdict of ["WRONG", "PARTLY_WRONG", "OUTDATED", "NOT_IN_SOURCE", "WEAK_JUDGEMENT"])
      expect(counted({ verdict }), verdict).toEqual(["objection"]);
    expect(counted({ verdict: "UNREACHABLE" })).toEqual(["none"]);
  });
  it("ignores and reports an answer that names no claim, or is not in the asked form", () => {
    const bad = [
      answer({ id: "P01-01" }),
      answer({ id: "P01-02-xyz" }),
      answer({ id: "P01-03-1a2b3c4d", verdict: "Confirmed!" }),
      answer({ id: "P01-04-1a2b3c4d", listed_source_opened: "yes" }),
    ];
    const read = readAnswer(block(bad), "Muse");
    expect(read.answers).toEqual([]);
    expect(read.problems).toHaveLength(4);
    expect(read.problems[0]).toMatch(/P01-01 does not carry the code/);
  });
});

describe("a disagreement", () => {
  const read = (over: Record<string, unknown>) =>
    readAnswer(block([answer({ source_says: "founded in 2012", ...over })]), "Muse");

  it("counts however it is written", () => {
    for (const over of [
      { verdict: "Wrong" },
      { verdict: "PARTLY WRONG" },
      { verdict: "Not confirmed" },
      { verdict: "WRONG", urls_opened: undefined },
      { verdict: "WRONG", urls_opened: "https://alpha.example" },
      { verdict: "WRONG", id: "P01-01-1A2B3C4D" },
      { verdict: "Confirmed", listed_source_supports: false },
    ]) {
      const { answers, problems } = read(over);
      expect(answers, JSON.stringify(over)).toMatchObject([
        { code: "1a2b3c4d", answer: { counts: "objection", says: "founded in 2012" } },
      ]);
      expect(problems).toEqual([]);
    }
    expect(read({ verdict: "Unreachable" }).answers).toEqual([]);
    expect(read({ verdict: undefined }).problems).toHaveLength(1);
  });
  it("is found outside a code block and between tildes, or at least reported", () => {
    const wrong = JSON.stringify(answer({ verdict: "WRONG" }));
    const other = block([{ company: "Fictional Alpha", what: "Series B" }]);
    for (const text of [`[${wrong}]\n${other}`, `~~~json\n[${wrong}]\n~~~\n${other}`])
      expect(readAnswer(text, "Muse").answers.map((a) => a.answer.counts)).toEqual(["objection"]);
    const prose = readAnswer(`P01-01-1a2b3c4d is wrong.\n${other}`, "Muse");
    expect(prose.problems).toEqual(["P01-01-1a2b3c4d is named, but no answer to it was read"]);
  });
});

describe("reading a whole answer", () => {
  it("takes the results, the missing events and the text around them apart", () => {
    const missing = [
      { company: "Fictional Alpha", what: "Series B", date: "2025", url: "", quote: "" },
    ];
    const text = `Problems first: none.\n\n${block([answer()])}\nMissing:\n${block(missing)}`;
    const read = readAnswer(text, "Muse");
    expect(read.answers.map((a) => a.code)).toEqual(["1a2b3c4d"]);
    expect(read.missing).toMatchObject([{ company: "Fictional Alpha", what: "Series B" }]);
    expect(read.problems).toEqual([]);
  });
  it("keeps the whole results of an answer that was cut off and continued", () => {
    const one = JSON.stringify(answer({ source_says: "a } in the text" }));
    const two = JSON.stringify(answer({ id: "P01-02-aaaaaaaa" }));
    const three = JSON.stringify(answer({ id: "P01-03-bbbbbbbb" }));
    const text = `\`\`\`json\n[${one},\n${two},\n{"id": "P01-03-bbb\n\nSTOPPED AT P01-02\n\`\`\`json\n[${three}]\n\`\`\``;
    const read = readAnswer(text, "Muse");
    expect(read.answers.map((a) => a.code)).toEqual(["1a2b3c4d", "aaaaaaaa", "bbbbbbbb"]);
    expect(read.problems[0]).toMatch(/cut off; only its 2 whole answers count/);
  });
});

describe("saved answers", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("keeps every answer to a claim, names the tool, and never counts Claude", () => {
    const cache = mkdtempSync(join(tmpdir(), "candef-answers-"));
    dirs.push(cache);
    const save = (folder: string, file: string, text: string) => {
      mkdirSync(join(cache, "muse-check", folder), { recursive: true });
      writeFileSync(join(cache, "muse-check", folder, file), text);
    };
    save("batch11/returns", "P01.md", block([answer()]));
    save("batch11/returns", "P01__gemini.md", block([answer({ verdict: "WRONG" })]));
    save("batch11/returns", "P01__claude.md", block([answer({ id: "P01-09-cccccccc" })]));
    save("batch11/packs", "P01.md", block([answer({ id: "P01-01-dddddddd" })]));
    save("batch11/returns", "P02.docx", "not text");
    const { byCode, problems } = loadAnswers(cache);
    expect([...byCode.keys()]).toEqual(["1a2b3c4d"]);
    expect(byCode.get("1a2b3c4d")!.map((a) => [a.tool, a.counts])).toEqual([
      ["Muse", "confirmed"],
      ["gemini", "objection"],
    ]);
    expect(problems.join()).toMatch(/Claude does not count/);
    expect(problems.join()).toMatch(/P02.docx cannot be read/);
    // Folders inside `returns` are read, and a company's own name does not make Claude the author.
    save("opus-dynamics/returns/second", "P01.md", block([answer({ id: "P01-01-eeeeeeee" })]));
    expect(loadAnswers(cache).byCode.get("eeeeeeee")).toHaveLength(1);
    // The general look at the site has no codes: it neither counts nor fills the owner's page.
    const { length } = loadAnswers(cache).problems;
    save("returns", "P01.md", block([answer({ id: "P01-01" }), answer({ id: "P01-02" })]));
    expect(loadAnswers(cache).problems).toHaveLength(length);
    save("returns", "P02.md", block([{ id: "P02-01-ffffffff", verdict: "CONFIRMED" }]));
    expect(loadAnswers(cache).problems.join()).toMatch(/P02-01-ffffffff is not in the asked form/);
    expect(loadAnswers(join(cache, "nothing"))).toEqual({
      byCode: new Map(),
      missing: [],
      problems: [],
    });
  });
});
