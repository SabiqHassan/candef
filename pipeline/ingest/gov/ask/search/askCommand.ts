/**
 * `npm run leads -- ask "<question>"`: API mode. Reads research-cache/grant-ask/search-providers.json
 * (provider names and key variable NAMES, never keys) and the optional keys.env, runs the agent and
 * prints the checked answer. Refuses with a plain message when no key is available.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseKeysFile } from "../pool";
import { anthropic, NoKeyError, openaiCompatible, runAgent, SearchProviders } from "./agent";
import { answerMd } from "./card";
import type { LeadStore } from "./index";

const EXAMPLE_CONFIG = {
  default: "claude",
  providers: [
    { name: "claude", kind: "anthropic", model: "claude-haiku-5-5", keyEnv: "ANTHROPIC_API_KEY" },
    {
      name: "groq",
      kind: "openai",
      model: "<model id>",
      keyEnv: "GROQ_API_KEY",
      baseUrl: "https://api.groq.com/openai/v1",
    },
  ],
};

/** The provider file, and a function that puts a question to its default provider; null when there is no file. */
export async function readProviders(store: LeadStore, root: string, configPath?: string) {
  const dir = join(root, "research-cache", "grant-ask");
  const file = configPath ? resolve(configPath) : join(dir, "search-providers.json");
  if (!existsSync(file)) return { file, ask: null };
  const cfg = SearchProviders.parse(JSON.parse(await readFile(file, "utf8")));
  const keysPath = join(dir, "keys.env");
  const keysFile = parseKeysFile(existsSync(keysPath) ? await readFile(keysPath, "utf8") : "");
  const ask = async (question: string, log?: (line: string) => void) => {
    const p = cfg.default ? cfg.providers.find((x) => x.name === cfg.default) : cfg.providers[0];
    if (!p) throw new Error("no provider named undefined in the config");
    const adapter = p.kind === "anthropic" ? anthropic : openaiCompatible;
    const model = adapter({ ...p, keysFile });
    return runAgent({ model, question, store, maxOutputTokens: p.maxOutputTokens, log });
  };
  return { file, ask };
}

export async function askCommand(
  store: LeadStore,
  root: string,
  question: string,
  configPath: string | undefined,
  out: (s: string) => void,
): Promise<number> {
  const { file, ask } = await readProviders(store, root, configPath);
  if (!ask) {
    out(
      `API mode needs a provider file at ${file}. Create it like this (it holds the NAME of the key variable, never the key):\n${JSON.stringify(EXAMPLE_CONFIG, null, 2)}\nThen add the key as described in docs/LEADS_SEARCH.md.`,
    );
    return 1;
  }
  try {
    const r = await ask(question, (line) => out(`  (${line})`));
    const how =
      r.source === "model"
        ? "model answer, citations checked against the stored rows"
        : `plain search fallback: ${r.note}`;
    out(answerMd(r.answer));
    out(`\n[${how}; ${r.requests} model request(s), ${r.toolSteps} tool step(s)]`);
    return r.source === "model" ? 0 : 2;
  } catch (e) {
    if (!(e instanceof NoKeyError)) throw e;
    out(e.message);
    return 1;
  }
}
