/**
 * Leads search: filters, ranking and company lookup over the lead index (leadIndex.ts).
 *
 * No React, no model, no network. The index files live in research-cache/grant-ask/index/ and are
 * built by `npm run grant-ask -- index`. Leads are unverified; nothing here writes under research/.
 */
import { existsSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SearchQuery, type SearchQueryInput } from "../../../../../src/domain/leads/query";
import { matchedFields } from "../../../../../src/domain/leads/rank";
import { rankLeads, type LeadLine } from "../../../../../src/domain/leads/search";
import type { LeadRow } from "../leadIndex";
import type { CompanyProfile } from "../profiles";
import { lineTagIds } from "../tags";
import { readJsonl } from "../util";
import { buildCard } from "./card";
import type { Answer } from "./schema";

/** A company of the index with its stored government rows. */
export type SearchDoc = LeadRow & { lines: LeadLine[] };

/** The lead index in a working folder. A store without a folder holds only the given companies (tests). */
export class LeadStore {
  constructor(
    private readonly root: string | null,
    private byKey?: Map<string, SearchDoc>,
  ) {}

  private path(...parts: string[]) {
    return join(this.root ?? "", "research-cache", "grant-ask", ...parts);
  }

  /** The companies that are not tier "out", by key. Read once. */
  async docs(): Promise<Map<string, SearchDoc>> {
    if (this.byKey) return this.byKey;
    const file = this.path("index", "search.jsonl");
    if (!existsSync(file))
      throw new Error(
        "lead index not found: run `npm run grant-ask -- index` first (it writes research-cache/grant-ask/index/)",
      );
    return (this.byKey = new Map((await readJsonl<SearchDoc>(file)).map((d) => [d.key, d])));
  }

  /** One company by key. Tier "out" companies are read back from leads.jsonl and profiles.jsonl. */
  async get(key: string): Promise<{ row: LeadRow; lines: LeadLine[] } | null> {
    const hit = (await this.docs()).get(key);
    if (hit) return { row: hit, lines: hit.lines };
    if (this.root === null) return null;
    const leads = await readFile(this.path("index", "leads.jsonl"));
    const start = leads.indexOf(`{"key":${JSON.stringify(key)},`);
    if (start < 0) return null;
    const row = JSON.parse(leads.toString("utf8", start, leads.indexOf("\n", start))) as LeadRow;
    const profiles = await open(this.path("full", "profiles.jsonl"));
    try {
      const { buffer } = await profiles.read({
        buffer: Buffer.alloc(row.profileLength),
        position: row.profileOffset,
      });
      const p = JSON.parse(buffer.toString("utf8")) as CompanyProfile;
      if (p.key !== key)
        throw new Error("index is out of date: rebuild it with `npm run grant-ask -- index`");
      return { row, lines: p.lines };
    } finally {
      await profiles.close();
    }
  }
}

/** The best cards for a query, and how many companies matched it before the limit. */
export async function searchLeads(store: LeadStore, input: SearchQueryInput) {
  const q = SearchQuery.parse(input);
  const ranked = rankLeads([...(await store.docs()).values()], q, lineTagIds);
  return {
    total: ranked.length,
    cards: ranked
      .slice(0, q.limit)
      .map(({ d, score }) =>
        buildCard(d, d.lines, matchedFields(q.text ?? "", d).slice(0, 8), score),
      ),
  };
}

/** One company with every stored government row, and its card. */
export async function getCompany(store: LeadStore, key: string) {
  const company = await store.get(key);
  return company && { ...company, card: buildCard(company.row, company.lines) };
}

/**
 * Checks that every government source in an answer points at a real stored row and repeats that
 * row's date, department, value and reference. Returns one message per problem (empty means ok).
 * Web sources are checked for shape only; whether a page says what a claim says is for a reader.
 */
export async function checkAnswerCitations(store: LeadStore, answer: Answer): Promise<string[]> {
  const problems: string[] = [];
  const looked = new Map<string, ReturnType<LeadStore["get"]>>();
  const company = (key: string) => {
    const known = looked.get(key) ?? store.get(key);
    looked.set(key, known);
    return known;
  };
  for (const lead of answer.leads) {
    const report = (problem: string) => problems.push(`${lead.name}: ${problem}`);
    if (!(await company(lead.key))) report(`unknown company key ${lead.key}`);
    for (const s of lead.claims.flatMap((c) => c.sources)) {
      if (s.kind === "web") continue;
      const doc = await company(s.key);
      const l = doc?.lines[s.line];
      if (!doc) report(`source cites unknown key ${s.key}`);
      else if (!l) report(`${s.key} has no line ${s.line}`);
      else if (
        s.kind !== `gov_${l.kind}` ||
        s.date !== l.date ||
        s.ref !== l.ref ||
        Math.abs(s.value - l.value) > 0.5 ||
        s.department !== l.department
      )
        report(`source ${s.key} line ${s.line} does not match the stored row`);
    }
  }
  return problems;
}
