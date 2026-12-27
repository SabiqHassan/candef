/**
 * API mode of the leads search: a small tool-calling loop around any chat model.
 *
 * The model may call search_leads, get_company and web_lookup; its final message must be an
 * `Answer` (schema.ts) whose government citations match the stored rows. If it is not, the user
 * gets the plain search result with a note, never an unchecked answer.
 *
 * Built and tested with fake models only: no network call happens unless the caller supplies a
 * real adapter and a key. Keys come from the environment or research-cache/grant-ask/keys.env,
 * and are never printed, logged or placed in an error message.
 */
import { z } from "zod";
import { resolveKey } from "../pool";
import { checkAnswerCitations, searchLeads, type LeadStore } from "./index";
import { Answer, LEAD_LABEL } from "./schema";
import { errorText, runTool, toolDefs, type ToolDef } from "./tools";

// ---- Model interface -----------------------------------------------------------------------------

interface ToolCall {
  id: string;
  name: string;
  /** Parsed arguments, or undefined with a `parseError` when they were not valid JSON. */
  arguments?: unknown;
  parseError?: string;
}

export interface CompleteResult {
  text?: string;
  toolCalls?: ToolCall[];
}

export interface CompleteRequest {
  system: string;
  messages: (
    | { role: "user"; text: string }
    | ({ role: "assistant" } & CompleteResult)
    | { role: "tool"; callId: string; name: string; content: string }
  )[];
  tools: ToolDef[];
  maxOutputTokens: number;
}

export interface ChatModel {
  complete(req: CompleteRequest): Promise<CompleteResult>;
}

// ---- Keys and errors -----------------------------------------------------------------------------

export class NoKeyError extends Error {
  constructor(keyEnv: string) {
    super(
      `No API key found for ${keyEnv}. Set it once in your own terminal (setx ${keyEnv} "<key>") or add a line ${keyEnv}=<key> to research-cache/grant-ask/keys.env, then run again. See docs/LEADS_SEARCH.md.`,
    );
  }
}

/** Provider replies are untyped JSON; fields are read defensively and every result is validated. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

interface AdapterOptions {
  keyEnv: string;
  model: string;
  baseUrl?: string;
  /** Entries of keys.env, already parsed. */
  keysFile?: Record<string, string>;
}

/** Posts to a provider with its key; the key is stripped from every error. */
async function post(
  { keyEnv, baseUrl, keysFile = {} }: AdapterOptions,
  [defaultUrl, path]: [string, string],
  headers: (key: string) => Record<string, string>,
  body: unknown,
): Promise<Json> {
  const key = resolveKey(keyEnv, keysFile);
  if (!key) throw new NoKeyError(keyEnv);
  const fail = (message: string) => {
    throw new Error(message.replaceAll(key, "[key]"));
  };
  const res = await fetch((baseUrl ?? defaultUrl).replace(/\/$/, "") + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers(key) },
    body: JSON.stringify(body),
  }).catch((e) => fail(`request to the model provider failed: ${errorText(e)}`));
  const text = await res.text();
  const start = text.slice(0, 200).replace(/\s+/g, " ");
  if (!res.ok) fail(`model provider answered HTTP ${res.status}: ${start}`);
  try {
    return JSON.parse(text);
  } catch {
    return fail("model provider returned a reply that is not JSON");
  }
}

// ---- Adapters ------------------------------------------------------------------------------------

/** One tool call of a reply; OpenAI sends the arguments as JSON text, Anthropic as an object. */
function toolCall(id: Json, i: number, name: Json, args: Json): ToolCall {
  const call = { id: String(id ?? `call_${i}`), name: String(name ?? "") };
  if (typeof args !== "string") return { ...call, arguments: args ?? {} };
  try {
    return { ...call, arguments: JSON.parse(args || "{}") };
  } catch {
    return { ...call, parseError: "the arguments were not valid JSON" };
  }
}

/** The tools of a request; a request without tools must not carry an empty list. */
const toolList = <T>(tools: ToolDef[], shape: (t: ToolDef) => T): T[] | undefined =>
  tools.length ? tools.map(shape) : undefined;

/** Any OpenAI-compatible chat/completions API with tool calling (OpenAI, Groq, many hosts). */
export const openaiCompatible = (opts: AdapterOptions): ChatModel => ({
  async complete(req) {
    const history = req.messages.map((m) => {
      if (m.role === "user") return { role: "user", content: m.text };
      if (m.role === "tool") return { role: "tool", tool_call_id: m.callId, content: m.content };
      const calls = m.toolCalls?.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) },
      }));
      return { role: "assistant", content: m.text ?? null, tool_calls: calls };
    });
    const reply = await post(
      opts,
      ["https://api.openai.com/v1", "/chat/completions"],
      (key) => ({ authorization: `Bearer ${key}` }),
      {
        model: opts.model,
        messages: [{ role: "system", content: req.system }, ...history],
        max_tokens: req.maxOutputTokens,
        tools: toolList(req.tools, (t) => ({ type: "function", function: t })),
      },
    );
    const msg = reply.choices?.[0]?.message;
    if (!msg) throw new Error("model provider reply had no message");
    const calls = (msg.tool_calls ?? []).map((c: Json, i: number) =>
      toolCall(c.id, i, c.function?.name, c.function?.arguments),
    );
    if (calls.length) return { toolCalls: calls, text: msg.content ?? undefined };
    return { text: typeof msg.content === "string" ? msg.content : "" };
  },
});

/** Anthropic Messages API with tools. */
export const anthropic = (opts: AdapterOptions): ChatModel => ({
  async complete(req) {
    const messages: { role: "user" | "assistant"; content: unknown[] }[] = [];
    for (const m of req.messages) {
      const role = m.role === "assistant" ? "assistant" : "user";
      const calls = m.role === "assistant" ? (m.toolCalls ?? []) : [];
      const content = [
        ...(m.role === "tool"
          ? [{ type: "tool_result", tool_use_id: m.callId, content: m.content }]
          : []),
        ...(m.role !== "tool" && m.text ? [{ type: "text", text: m.text }] : []),
        ...calls.map(({ id, name, arguments: input = {} }) => ({
          type: "tool_use",
          id,
          name,
          input,
        })),
      ];
      // The provider refuses a message without content (a model may have answered with nothing).
      if (!content.length) continue;
      const last = messages.at(-1);
      // All tool results of one turn go back in a single user message.
      if (last?.role === role) last.content.push(...content);
      else messages.push({ role, content });
    }
    const reply = await post(
      opts,
      ["https://api.anthropic.com", "/v1/messages"],
      (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
      {
        model: opts.model,
        max_tokens: req.maxOutputTokens,
        system: req.system,
        messages,
        tools: toolList(req.tools, ({ parameters, ...t }) => ({ ...t, input_schema: parameters })),
      },
    );
    const blocks: Json[] = Array.isArray(reply.content) ? reply.content : [];
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => String(b.text ?? ""))
      .join("");
    const calls = blocks
      .filter((b) => b.type === "tool_use")
      .map((b, i) => toolCall(b.id, i, b.name, b.input));
    return calls.length ? { toolCalls: calls, text: text || undefined } : { text };
  },
});

// ---- Config --------------------------------------------------------------------------------------

/** research-cache/grant-ask/search-providers.json. Never holds a key, only the name of its variable. */
export const SearchProviders = z.object({
  default: z.string().optional(),
  providers: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        kind: z.enum(["anthropic", "openai"]),
        model: z.string().min(1),
        keyEnv: z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "keyEnv is the NAME of a variable, not a key"),
        baseUrl: z.string().url().optional(),
        maxOutputTokens: z.number().int().positive().optional(),
      }),
    )
    .min(1),
});

// ---- The loop ------------------------------------------------------------------------------------

const AGENT_SYSTEM = `You answer questions about companies in Canadian federal grants and contracts data, using ONLY the tools search_leads, get_company and web_lookup.

Rules:
- Use only what the tools return. Do not use outside knowledge of any company.
- Every claim must cite its source: copy the "sources" of the claims you use from the tool results exactly (government rows with key, line, date, department, programme or category, value, ref). Never invent a source, a date, an amount or a URL.
- If a fact is not in the tool results, put it in "unknowns" as unknown, not_found or not_researched. Never guess a founding year, owner or product.
- Do not use licensed databases (PitchBook, Crunchbase and similar). A web_lookup that answers not_researched or not_configured means the fact stays unknown.
- Every lead is an unverified lead from public government data; keep the label "${LEAD_LABEL}".
- Search with several different queries when the first is too narrow or too wide. Prefer tier A; mention tiers B-D only when asked.
- Finish with ONE JSON object and nothing else, in this shape: {"question": string, "summary": string, "leads": [{"key", "name", "tier", "whyMatched", "claims": [{"text", "sources": [...]}], "unknowns": [{"field", "state", "note"?}]}], "searchesRun": [string], "notes": [string], "label": "${LEAD_LABEL}"}.`;

/**
 * Standing guidance sent with every request, after AGENT_SYSTEM. It teaches the model how a user's plain
 * words map onto search_leads filters. It adds no facts and relaxes none of the rules above.
 */
const AGENT_GUIDE = `How to turn a request into searches:
- Read the user's words literally, then pick filters: topic words -> "tags" (and "text" for specific words); a place -> "provinces" (two-letter codes, or atlantic, prairies, territories); a program such as IDEaS, DIANA, RDII, SADI or IRAP -> "programmes"; a department such as National Defence or the Canadian Space Agency -> "departments"; a money limit -> "maxTotalValue".
- Tags (use only these): uas_drones, space, cyber, robotics_autonomy, aerospace_aviation, maritime_naval, land_vehicles, weapons_munitions, sensors_optics_radar, comms_electronics, ai_software, simulation_training, cbrn_medical, energy_power, materials_manufacturing, security_services. "Drone", "UAS", "UAV", "uncrewed" -> uas_drones. "Satellite", "launch", "orbit" -> space.
- "First-time grant recipient", "first grant", "new to government funding" -> firstTimeGrantRecipient: true.
- A year in the request ("in 2026", "since 2023") is a date filter, not a topic word. "Got their first grant in 2026" -> firstGrantAfter "2026-01-01". "Appeared in the data since 2022" -> firstSeenAfter "2022-01-01". Say in "notes" exactly which date field you used, and that these are dates in the government data, not company founding dates.
- Founding year, number of employees, owners and products are not in the data: do not filter on them and list them under "unknowns". If the user asks for them, say what the data can and cannot answer.
- Keep tier A unless the user asks for ordinary suppliers (then add B or C) or for everything.
- If a search returns nothing, widen it once (drop the narrowest filter) and say you did. If it returns more than the user can read, give the best 10 and say how many matched in total.
- If the request is too vague to search (for example "good companies"), ask one short clarifying question in "summary" with an empty "leads" list.
- Refuse requests to rank companies as investments, to give investment advice, or to name private individuals. Say so in "summary".
Answer size and format (the answer must always be complete, valid JSON):
- Return at most 10 leads, ranked best first. If more matched, say the total count in "summary".
- At most 3 claims per lead, each one short, and copy each source object exactly once as the tool gave it. Do not repeat the same claim or source on several leads.
- Keep "whyMatched" and every "note" to one sentence. Never include commentary or markdown outside the JSON object.
- If the data does not support the filters the user asked for (for example the first-grant date does not fall in the requested year), leave that company out. Do not include near misses to fill the list; say how many you left out in "notes".
- Be honest and plain: say what the data shows, what it cannot show, and never overstate. A grant or contract is not proof of a product, a customer, an investment or an endorsement.
Style of the answer: "summary" is two or three plain sentences with the count, the filters used and the main caveat. "whyMatched" is one sentence per company naming the programme, department or tag that matched. Put amounts in Canadian dollars exactly as the rows state them. Never claim a company is verified, eligible or recommended.`;

/** Model turns that call tools. */
const MAX_TOOL_STEPS = 8;
/** Characters of one tool result sent back to the model. */
const MAX_TOOL_RESULT_CHARS = 24_000;

/** Cut a search result down to a size the model can read, dropping the lowest-ranked cards. */
export function fitResult(value: unknown, maxChars: number): string {
  let text = JSON.stringify(value);
  let cards = (value as { cards?: unknown[] }).cards ?? [];
  while (text.length > maxChars && cards.length > 1) {
    cards = cards.slice(0, Math.floor(cards.length * 0.7));
    text = JSON.stringify({ ...(value as object), cards, truncated: true });
  }
  return text.slice(0, maxChars);
}

async function plainFallback(store: LeadStore, question: string, why: string): Promise<Answer> {
  const r = await searchLeads(store, { text: question, limit: 10 });
  return {
    question,
    summary: `The model's answer could not be used (${why}). These are the top plain keyword-search results for the question, tier A.`,
    leads: r.cards.map(({ key, name, tier, claims, unknowns, matchedOn }) => {
      const terms = [...new Set(matchedOn.flatMap((m) => m.terms))].slice(0, 6).join(", ");
      const whyMatched = `Keyword match on: ${terms || "tier A listing"}`;
      return { key, name, tier, whyMatched, claims, unknowns };
    }),
    searchesRun: [JSON.stringify({ text: question, tiers: ["A"], limit: 10 })],
    notes: [`${r.total} tier A companies matched the plain search; showing ${r.cards.length}.`],
    label: LEAD_LABEL,
  };
}

/** The model's final message as an answer whose citations hold, or the reason it is not one. */
async function checkedAnswer(text: string, store: LeadStore): Promise<Answer | string> {
  const body = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const json = /\{[\s\S]*\}/.exec(body)?.[0];
  if (!json) return "no JSON object in the final message";
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    return errorText(e);
  }
  const { data: answer, error } = Answer.safeParse(raw);
  if (error) return `not a valid Answer: ${z.prettifyError(error).slice(0, 400)}`;
  const problems = await checkAnswerCitations(store, answer);
  // The web lookup slot returns no page yet, so any web source is made up.
  for (const l of answer.leads)
    for (const s of l.claims.flatMap((c) => c.sources))
      if (s.kind === "web")
        problems.push(`${l.name}: web source ${s.url} was not returned by any tool`);
  return problems.length ? `citation problems: ${problems.slice(0, 4).join("; ")}` : answer;
}

/** Asks the model until it answers: at most MAX_TOOL_STEPS turns with tools and one repair. */
export async function runAgent(opts: {
  model: ChatModel;
  question: string;
  store: LeadStore;
  maxOutputTokens?: number;
  log?: (line: string) => void;
}) {
  const { model, question, store, maxOutputTokens = 4000 } = opts;
  const messages: CompleteRequest["messages"] = [{ role: "user", text: question }];
  const counts = { requests: 0, toolSteps: 0 };
  let repaired = false;
  /** The plain search result, with the reason the model's answer is not used. */
  const fallback = async (note: string) => ({
    answer: await plainFallback(store, question, note),
    source: "fallback" as const,
    note,
    ...counts,
  });

  for (;;) {
    const mayCallTools = counts.toolSteps < MAX_TOOL_STEPS;
    counts.requests++;
    let reply: CompleteResult;
    try {
      reply = await model.complete({
        system: `${AGENT_SYSTEM}\n\n${AGENT_GUIDE}`,
        messages,
        tools: mayCallTools ? toolDefs() : [],
        maxOutputTokens,
      });
    } catch (e) {
      if (e instanceof NoKeyError) throw e;
      return fallback(errorText(e));
    }
    const { toolCalls = [], text = "" } = reply;
    if (toolCalls.length && !mayCallTools)
      return fallback(`the model kept calling tools after ${MAX_TOOL_STEPS} steps`);
    messages.push({ role: "assistant", ...reply });

    if (toolCalls.length) {
      counts.toolSteps++;
      for (const { id: callId, name, arguments: args, parseError } of toolCalls) {
        const out = parseError
          ? { ok: false as const, error: `${parseError}; send valid JSON arguments` }
          : await runTool(store, name, args, 15);
        const content = out.ok
          ? fitResult(out.result, MAX_TOOL_RESULT_CHARS)
          : JSON.stringify({ error: out.error });
        opts.log?.(`tool ${name}`);
        messages.push({ role: "tool", callId, name, content });
      }
      continue;
    }

    const answer = await checkedAnswer(text, store);
    if (typeof answer !== "string")
      return { answer, source: "model" as const, note: undefined, ...counts };
    if (repaired) return fallback(answer);
    repaired = true;
    messages.push({
      role: "user",
      text: `Your final message was not accepted: ${answer}. Reply again with ONE corrected JSON object only, copying sources exactly from the tool results.`,
    });
  }
}
