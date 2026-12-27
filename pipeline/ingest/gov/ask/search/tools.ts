/**
 * The tools of the leads agent: search_leads, get_company, web_lookup. One definition list serves the
 * CLI (`leads tools`), the API-mode agent and the tests, so the three always agree.
 */
import { z } from "zod";
import { SearchQuery } from "../../../../../src/domain/leads/query";
import { getCompany, searchLeads, type LeadStore } from "./index";

const GetCompanyArgs = z.object({ key: z.string().min(1) });
const WebLookupArgs = z.object({ name: z.string().min(1), question: z.string().min(1) });

const TOOLS: Record<
  string,
  {
    description: string;
    args: z.ZodType;
    run: (store: LeadStore, args: unknown, maxLimit: number) => unknown;
  }
> = {
  search_leads: {
    description:
      "Search the index of companies in Canadian federal grants and contracts data that may have a defence, security or space link. Returns ranked lead cards; every claim on a card lists the government rows behind it. Leads are unverified. Default tier is A (strongest link).",
    args: SearchQuery,
    run: (store, args, maxLimit) => {
      const q = SearchQuery.parse(args ?? {});
      return searchLeads(store, { ...q, limit: Math.min(q.limit, maxLimit) });
    },
  },
  get_company: {
    description:
      "One company by its key (from a search result): the full index row, every stored government row, and its card.",
    args: GetCompanyArgs,
    run: async (store, args) => {
      const { key } = GetCompanyArgs.parse(args);
      const company = await getCompany(store, key);
      if (!company) throw new Error(`no company with key ${key}`);
      return company;
    },
  },
  web_lookup: {
    description:
      "Look up a fact the government data does not hold (founding year, what the company makes). May answer not_researched or not_configured; then report the fact as unknown.",
    args: WebLookupArgs,
    run: (_store, args) => {
      WebLookupArgs.parse(args);
      return webLookup();
    },
  },
};

/**
 * Web lookup slot; nothing here touches the network. In Claude mode the session does the web step
 * itself and records each page it read as a `web` source. In API mode a search provider can be
 * plugged in later: until then a key in CANDEF_WEBSEARCH_API_KEY only changes the answer. The key is
 * never read into a result, logged or put in an error.
 */
export const webLookup = (env: Record<string, string | undefined> = process.env) =>
  env.CANDEF_WEBSEARCH_API_KEY
    ? {
        state: "not_configured",
        note: "A web search key is set (CANDEF_WEBSEARCH_API_KEY) but no search provider is implemented yet.",
      }
    : {
        state: "not_researched",
        note: "No web search provider is configured. In Claude mode the session searches the web itself and cites the pages it read.",
      };

/** Each tool with the JSON Schema of its arguments. */
export const toolDefs = () =>
  Object.entries(TOOLS).map(([name, { description, args }]) => {
    const { $schema: _, ...parameters } = z.toJSONSchema(args, { io: "input" });
    return { name, description, parameters: parameters as Record<string, unknown> };
  });
export type ToolDef = ReturnType<typeof toolDefs>[number];

/** Run a tool by name. Bad arguments come back as an error the model can read, never as a throw. */
export async function runTool(
  store: LeadStore,
  name: string,
  args: unknown,
  /** Largest `limit` a model may ask for in one search (keeps replies small). */
  maxLimit: number,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool) return { ok: false, error: `unknown tool ${name}` };
  try {
    return { ok: true, result: await tool.run(store, args, maxLimit) };
  } catch (e) {
    const bad = e instanceof z.ZodError;
    return { ok: false, error: bad ? `bad arguments: ${z.prettifyError(e)}` : errorText(e) };
  }
}

/** An error message that cannot carry a secret: the first line only, no environment values. */
export const errorText = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
