/**
 * Leads search command line. Reads the lead index built by `npm run grant-ask -- index`; makes no
 * network call, except `ask`, which calls a model provider and refuses without a key.
 *
 *   npm run leads -- search [--text "drone"] [--tags uas_drones,space] [--tiers A,B] [--provinces QC,atlantic]
 *        [--first-seen-after 2022] [--first-grant-after 2022] [--first-time] [--max-total-value 100000]
 *        [--departments "National Defence"] [--programmes IDEaS] [--programme-since 2023] [--categories radar,ammunition]
 *        [--limit 20] [--json | --md]
 *   npm run leads -- get <company key> [--json | --md]   (write "~" for "|" in keys on Windows)
 *   npm run leads -- tools                     JSON tool schemas (API mode)
 *   npm run leads -- render <answer.json>      check an answer's citations and write <answer>.md
 *   npm run leads -- ask "<question>"          API mode (needs a key; see docs/LEADS_SEARCH.md)
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { SearchQueryInput } from "../../../../../src/domain/leads/query";
import { runAsScript } from "../../util";
import { money } from "../util";
import { askCommand } from "./askCommand";
import { answerMd, cardMd, type LeadCard } from "./card";
import { checkAnswerCitations, getCompany, LeadStore, searchLeads } from "./index";
import { Answer } from "./schema";
import { toolDefs } from "./tools";

const text = { type: "string" } as const;
const flag = { type: "boolean", default: false } as const;

const parseFlags = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      text,
      tags: text,
      tiers: text,
      provinces: text,
      "first-seen-after": text,
      "first-grant-after": text,
      "first-time": flag,
      "max-total-value": text,
      departments: text,
      programmes: text,
      categories: text,
      "programme-since": text,
      limit: text,
      json: flag,
      md: flag,
      config: text,
      out: text,
    },
  });

const LIST_FLAGS = [
  "tags",
  "tiers",
  "provinces",
  "departments",
  "programmes",
  "categories",
] as const;
/** The query the flags ask for; an empty flag counts as not given. The search checks the values. */
function queryFromFlags(v: ReturnType<typeof parseFlags>["values"]): SearchQueryInput {
  const words = (s: string) => s.split(",").flatMap((word) => word.trim() || []);
  const number = (s: string | undefined) => (s ? Number(s) : undefined);
  return {
    ...Object.fromEntries(LIST_FLAGS.map((name) => [name, v[name] ? words(v[name]) : undefined])),
    text: v.text || undefined,
    firstSeenAfter: v["first-seen-after"] || undefined,
    firstGrantAfter: v["first-grant-after"] || undefined,
    firstTimeGrantRecipient: v["first-time"] || undefined,
    maxTotalValue: number(v["max-total-value"]),
    programmeSince: v["programme-since"] || undefined,
    limit: number(v.limit),
  };
}

/** One company of a search, in two lines of plain text. */
function cardText(c: LeadCard, i: number): string {
  const facts = [
    `${String(i + 1).padStart(2)}. [${c.tier}] ${c.name}`,
    c.location,
    `first seen ${c.firstSeen ?? "?"}`,
    money(c.totals.grantValue + c.totals.contractValue),
    c.tags.slice(0, 4).join(","),
    `score ${c.score}`,
  ];
  const terms = [...new Set(c.matchedOn.flatMap((m) => m.terms))].slice(0, 6);
  return `${facts.join(" | ")}\n    key ${c.key}${terms.length ? ` | matched: ${terms.join(",")}` : ""}`;
}

export async function main(
  argv: string[],
  root = process.cwd(),
  out: (s: string) => void = (s) => console.log(s),
): Promise<number> {
  const [cmd, ...rest] = argv;
  const { values: v, positionals } = parseFlags(rest);
  const store = new LeadStore(root);
  const say = (s: string, code = 0) => {
    out(s);
    return code;
  };

  switch (cmd) {
    case "tools":
      return say(JSON.stringify(toolDefs(), null, 2));
    case "search": {
      const r = await searchLeads(store, queryFromFlags(v));
      if (v.json) return say(JSON.stringify(r, null, 2));
      const heading = `${r.total} matches, showing ${r.cards.length}`;
      if (v.md) return say([heading, "", ...r.cards.map(cardMd)].join("\n\n"));
      return say([heading, ...r.cards.map(cardText)].join("\n"));
    }
    case "get": {
      const key = positionals[0];
      if (!key) throw new Error("usage: get <company key>");
      // On Windows a "|" in a key is eaten by npm.cmd, so "~" is accepted in its place.
      const c =
        (await getCompany(store, key)) ?? (await getCompany(store, key.replaceAll("~", "|")));
      if (!c) return say(`no company with key ${key}`, 1);
      if (v.md) return say(cardMd(c.card));
      return say(JSON.stringify(v.json ? c : { card: c.card, lines: c.lines }, null, 2));
    }
    case "render": {
      const file = positionals[0];
      if (!file) throw new Error("usage: render <answer.json>");
      const { data, error } = Answer.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (error)
        return say(`answer does not match the Answer shape:\n${z.prettifyError(error)}`, 1);
      const problems = await checkAnswerCitations(store, data);
      if (problems.length) return say(`citation problems:\n- ${problems.join("\n- ")}`, 1);
      const target = v.out ?? file.replace(/\.json$/i, ".md");
      await writeFile(target, answerMd(data));
      return say(
        `ok: ${data.leads.length} leads, citations checked against the stored rows; wrote ${target}`,
      );
    }
    case "ask": {
      const question = positionals.join(" ").trim();
      if (!question) throw new Error('usage: ask "<question>"');
      return askCommand(store, root, question, v.config, out);
    }
  }
  throw new Error("commands: search, get, tools, render, ask");
}

runAsScript(import.meta.url, main);
