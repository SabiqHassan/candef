/**
 * Bring-your-own-key question answering, entirely in the visitor's browser. The visitor's Anthropic key
 * is sent only to api.anthropic.com from this page; it is never stored by the site and never sent to
 * any other host. The model can only call one tool, `search_leads`, which runs the same ranking code
 * as the Leads page over the loaded government-data leads. Leads are unverified.
 */
import type { LeadsFile, SiteLead } from "../../domain/leads/siteData";
import { TAG_IDS as TAGS } from "../../domain/leads/vocabulary";
import { searchLeadsIn } from "./leadsData";

/** The models offered: [id, label]. */
export const ASK_MODELS = [
  ["claude-haiku-5-5", "Haiku 5.5 (fastest, cheapest)"],
  ["claude-sonnet-5-5", "Sonnet 5.5 (better with vague requests)"],
] as const;

const MAX_STEPS = 6;

const SYSTEM = `You answer questions about companies found in Canadian federal grants and contracts data. Use ONLY the search_leads tool. Every company you mention must come from a tool result.

Rules:
- Use only what the tool returns. Do not use outside knowledge of any company.
- Cite the evidence for each company: the date, department, programme (or category), amount and reference number of the government row, exactly as the tool gives them. Never invent a source, date, amount or reference.
- If a fact is not in the results (founding year, what the company makes, owners, employees), say it is unknown. A grant or contract does not prove a product, a customer, an investment or an endorsement.
- Every result is an unverified lead from public government data. Say so once, plainly.
- Never give investment advice or rank companies as investments. Do not name private individuals.

Turning a request into filters:
- Topic words -> "tags" (and "text" for specific words). Tags: ${TAGS.join(", ")}. "Drone", "UAS", "UAV", "uncrewed" -> uas_drones. "Satellite", "launch", "orbit" -> space.
- A place -> "provinces" (two-letter codes, or atlantic, prairies, territories). A programme such as IDEaS, DIANA, RDII, SADI or IRAP -> "programmes". A money limit -> "maxTotalValue".
- "First-time grant recipient", "first grant" -> firstTimeGrantRecipient true.
- A year in the request is a date filter, not a topic word. "Got their first grant in 2026" -> firstGrantAfter "2026-01-01". "Appeared in the data since 2022" -> firstSeenAfter "2022-01-01". Say which date field you used, and that these are dates in the government data, not founding dates.
- If a search returns nothing, widen it once by dropping the narrowest filter, and say you did. If the request is too vague to search, ask one short question instead.

Answer format: plain text. Start with one or two sentences: how many companies matched, the filters you used, and the main caveat. Then at most 10 companies, best first. For each: name, province or city if known, the tags, and one to three evidence rows (date, department, programme or category, amount in Canadian dollars, reference). Keep it short and honest.`;

const TOOL = {
  name: "search_leads",
  description:
    "Search the loaded index of companies in Canadian federal grants and contracts data with a defence, security or space link. Returns ranked, unverified leads with the government rows behind them.",
  input_schema: {
    type: "object",
    properties: {
      text: { type: "string", description: "Keywords to match in names, projects and categories." },
      tags: { type: "array", items: { type: "string", enum: TAGS } },
      provinces: { type: "array", items: { type: "string" } },
      programmes: { type: "array", items: { type: "string" } },
      departments: { type: "array", items: { type: "string" } },
      firstSeenAfter: { type: "string", description: "YYYY-MM-DD" },
      firstGrantAfter: { type: "string", description: "YYYY-MM-DD" },
      firstTimeGrantRecipient: { type: "boolean" },
      maxTotalValue: { type: "number" },
      limit: { type: "number", description: "At most 15." },
    },
  },
};

const compact = (l: SiteLead) => ({
  name: l.name,
  provinces: l.provinces,
  cities: l.cities.slice(0, 2),
  tags: l.tags,
  firstSeen: l.firstDate,
  firstGrantDate: l.firstGrantDate,
  firstTimeGrantRecipient: l.firstTimeGrantRecipient,
  grantAgreements: l.grantAgreements,
  totalGrantValue: l.grantValue,
  totalContractValue: l.contractValue,
  triageReason: l.reason,
  evidence: l.lines.slice(0, 3).map((x) => ({
    kind: x.kind,
    date: x.date,
    department: x.department,
    programmeOrCategory: x.programme || x.description.slice(0, 80),
    title: x.title.slice(0, 120),
    value: x.value,
    ref: x.ref,
  })),
});

function runSearch(data: LeadsFile, input: Record<string, unknown>): string {
  const limit = Math.min(Number(input.limit) || 10, 15);
  const { total, hits } = searchLeadsIn(data, { ...input, limit });
  return JSON.stringify({ totalMatches: total, shown: hits.length, leads: hits.map(compact) });
}

export class AskError extends Error {}

interface Reply {
  content: (
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; input: Record<string, unknown> }
  )[];
  stop_reason: string;
}

/** One request to Anthropic; every failure becomes a plain message that never holds the key. */
async function send(apiKey: string, body: object): Promise<Reply> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new AskError("Could not reach api.anthropic.com. Check your connection and try again.");
  });
  if (res.status === 401)
    throw new AskError("Anthropic rejected that key (401). Check it and try again.");
  if (res.status === 429)
    throw new AskError(
      "Anthropic says you are over a rate or spending limit (429). Try again later.",
    );
  const reply = await res.json().catch(() => null);
  if (!res.ok) {
    // Anthropic's own explanation (for example "credit balance is too low") never holds the key.
    const why = reply?.error?.message;
    const detail = typeof why === "string" ? ` ${why.slice(0, 300)}` : "";
    throw new AskError(`Anthropic returned an error (HTTP ${res.status}).${detail}`);
  }
  if (!reply)
    throw new AskError("The answer was interrupted. Check your connection and try again.");
  return reply;
}

/** Runs the question. The key goes only to Anthropic; errors never echo it. */
export async function askInBrowser(opts: {
  apiKey: string;
  model: string;
  question: string;
  /** Waits until all leads have arrived; asked for only when the model searches. */
  data: () => Promise<LeadsFile>;
}): Promise<string> {
  // A pasted key with a stray space or a "smart" character cannot be sent as a header at all.
  if (!/^[\x21-\x7e]+$/.test(opts.apiKey))
    throw new AskError("That key contains a space or an unusual character. Paste it again.");
  const messages: { role: "user" | "assistant"; content: unknown }[] = [
    { role: "user", content: opts.question },
  ];
  for (let step = 0; step <= MAX_STEPS; step++) {
    const { content, stop_reason } = await send(opts.apiKey, {
      model: opts.model,
      max_tokens: 3000,
      system: SYSTEM,
      // The tool list stays the same in every step; the last step only forbids using it.
      tools: [TOOL],
      tool_choice: { type: step < MAX_STEPS ? "auto" : "none" },
      messages,
    });
    const calls = content.filter((b) => b.type === "tool_use");
    if (stop_reason === "tool_use" && calls.length) {
      const data = await opts.data();
      const results = calls.map((c) => ({
        type: "tool_result",
        tool_use_id: c.id,
        content: runSearch(data, c.input),
      }));
      messages.push({ role: "assistant", content }, { role: "user", content: results });
      continue;
    }
    const text = content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (stop_reason === "max_tokens")
      return `${text}\n\n(The answer was cut off at the length limit. Ask for fewer companies.)`.trim();
    return text || "The model returned no answer.";
  }
  throw new AskError("The model kept searching without answering. Try a narrower question.");
}
