import { z, type ZodType } from "zod";

const ORIGIN = "https://open.canada.ca";
const API = `${ORIGIN}/data/en/api/3/action/`;
// open.canada.ca/en/terms returned 404 on 2026-10-16. The client only talks to open.canada.ca, so it
// checks the dataset licence page there (Open Government Licence - Canada; read by Claude 2026-10-16).
// The site's general terms link to https://www.canada.ca/en/transparency/terms.html (read 2026-10-15).
const TERMS_URL = `${ORIGIN}/en/open-government-licence-canada`;
const USER_AGENT = "CANDEF-GovDiscovery/1.0 (read-only research leads; no evidence ingestion)";
const MAX_PAGES = 100;
const MAX_BYTES = 16 * 1024 * 1024;

const Package = z.object({
  id: z.string(),
  title: z.string(),
  resources: z.array(z.object({ id: z.string(), datastore_active: z.unknown().optional() })),
});
const PackageSearch = z.object({
  count: z.int().max(10),
  results: z.array(z.object({ id: z.unknown().optional(), title: z.unknown().optional() })),
});
const Records = z.object({
  records: z.array(z.record(z.string(), z.unknown())),
  fields: z.array(z.looseObject({ id: z.string(), type: z.string() })),
  total: z.int().nonnegative(),
});
export type ApiRecord = Record<string, unknown>;
export interface SearchOptions {
  limit: number;
  offset?: number;
  fields?: string[];
  sort?: string;
}
export interface SearchPort {
  search(id: string, options: SearchOptions): Promise<z.infer<typeof Records>>;
}
export interface MetadataPort extends SearchPort {
  packageShow(id: string): Promise<z.infer<typeof Package>>;
}
export const titleKey = (title: string) => title.toLowerCase().replace(/[^a-z0-9]/g, "");

interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; path: string }[];
  delays: number[];
}
function robotsGroups(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let group: RobotsGroup | undefined;
  let directives = true;
  for (const line of text.split(/\r?\n/)) {
    const clean = line.split("#")[0]!;
    const at = clean.indexOf(":");
    if (at < 0) continue;
    const key = clean.slice(0, at).trim().toLowerCase();
    const value = clean.slice(at + 1).trim();
    if (key === "user-agent") {
      if (!group || directives) groups.push((group = { agents: [], rules: [], delays: [] }));
      directives = false;
      group.agents.push(value.toLowerCase());
      continue;
    }
    if (!group) continue;
    directives = true;
    if ((key === "allow" || key === "disallow") && value)
      group.rules.push({ allow: key === "allow", path: value });
    if (key === "crawl-delay") {
      if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error("Invalid robots crawl-delay");
      group.delays.push(Number(value) * 1000);
    }
    if (key === "request-rate") {
      const rate = /^(\d+)\/(\d+)$/.exec(value);
      if (!rate || Number(rate[1]) < 1) throw new Error("Unsupported robots request-rate");
      group.delays.push((Number(rate[2]) * 1000) / Number(rate[1]));
    }
  }
  return groups;
}
function robotsPattern(path: string): RegExp {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^" + escaped.replaceAll("\\*", ".*").replace(/\\\$$/, "$"));
}
/** A small REP parser: longest path match; longest agent token; equally specific groups merge. */
export function robotsPolicy(text: string) {
  const scored = robotsGroups(text).map((group) => ({
    group,
    score: Math.max(
      ...group.agents.map((agent) => {
        if (agent === "*") return 0;
        return "candef-govdiscovery".includes(agent) ? agent.length : -1;
      }),
    ),
  }));
  const best = Math.max(0, ...scored.map((g) => g.score));
  const selected = scored.filter((g) => g.score === best).map((g) => g.group);
  const length = (path: string) => path.replace(/[*$]/g, "").length;
  const rules = selected
    .flatMap((g) => g.rules)
    .sort((a, b) => length(b.path) - length(a.path) || Number(b.allow) - Number(a.allow));
  return {
    delayMs: Math.max(20000, ...selected.flatMap((g) => g.delays)),
    allowed: (path: string) =>
      rules.find((rule) => robotsPattern(rule.path).test(path))?.allow ?? true,
  };
}

interface ClientOptions {
  termsReviewed: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}
export class CkanClient implements MetadataPort {
  private readonly options: Required<ClientOptions>;
  private last = -Infinity;
  private stopped = false;
  private policy?: ReturnType<typeof robotsPolicy>;
  private ready = false;
  private queue: Promise<unknown> = Promise.resolve();
  private pagesUsed = 0;
  constructor(options: ClientOptions) {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    this.options = { fetch, now: Date.now, sleep, ...options };
  }
  private stop(message: string): never {
    this.stopped = true;
    throw new Error(message);
  }
  /** One GET, spaced after the previous one; null when the connection failed. */
  private async attempt(url: URL, wait: number): Promise<Response | null> {
    const { fetch, now, sleep } = this.options;
    const spacing = Math.max(this.policy?.delayMs ?? 20000, wait);
    await sleep(Math.max(0, this.last + spacing - now()));
    this.last = now();
    return fetch(url, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain;q=0.9, text/html;q=0.5",
      },
      signal: AbortSignal.timeout(30000),
    }).catch(() => null);
  }
  private async read(response: Response): Promise<string> {
    if ([401, 403, 429].includes(response.status)) {
      await response.body?.cancel();
      this.stop(`Request refused (HTTP ${response.status}); no further requests`);
    }
    const chunks: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of response.body ?? []) {
      length += chunk.byteLength;
      if (length > MAX_BYTES) this.stop("Response exceeds size cap");
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    if (/captcha|cf-chl-|challenge-platform|just a moment|access denied/i.test(body))
      this.stop("Access challenge detected; no further requests");
    return body;
  }
  private async get(url: URL): Promise<string> {
    if (this.stopped) throw new Error("Client stopped after refusal or invalid response");
    if (this.policy && !this.policy.allowed(url.pathname + url.search))
      this.stop("Request blocked by robots policy");
    let wait = 0;
    for (let retries = 0; ; retries++) {
      const response = await this.attempt(url, wait);
      if (!response && retries === 2)
        throw new Error("Network request failed after three attempts");
      wait = 40000 * 2 ** retries;
      if (!response) continue;
      const body = await this.read(response);
      if (response.ok) return body;
      if (![500, 502, 503, 504].includes(response.status) || retries === 2)
        this.stop(`HTTP ${response.status}; redirects and access workarounds are disabled`);
      const retryAfter = response.headers.get("retry-after") ?? "";
      const retryMs = /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - this.options.now();
      wait = Math.max(wait, retryMs || 0);
    }
  }
  private async initialize() {
    if (this.ready) return;
    if (!this.options.termsReviewed)
      throw new Error(`Owner must review ${TERMS_URL} and pass --terms-reviewed before API use`);
    const robots = await this.get(new URL("/robots.txt", ORIGIN));
    if (robots.trimStart().startsWith("<")) this.stop("robots.txt returned an HTML challenge");
    this.policy = robotsPolicy(robots);
    // Check the actual API path before making even the terms request.
    if (!this.policy.allowed(new URL(API).pathname + "package_show"))
      this.stop("API disallowed by robots.txt");
    await this.get(new URL(TERMS_URL));
    this.ready = true;
  }
  /** Calls run one after another, however they are made. */
  private action<T>(
    action: string,
    parameters: Record<string, string | number | undefined>,
    result: ZodType<T>,
    invalid: string,
  ): Promise<T> {
    const run = this.queue.then(async () => {
      await this.initialize();
      const url = new URL(action, API);
      for (const [key, value] of Object.entries(parameters))
        if (value !== undefined) url.searchParams.set(key, String(value));
      const body = await this.get(url);
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        this.stop("Expected plain JSON; possible HTML challenge");
      }
      if (data?.success !== true || data.result === undefined)
        this.stop("CKAN action rejected or malformed; response body withheld");
      const parsed = result.safeParse(data.result);
      return parsed.success ? parsed.data : this.stop(invalid);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
  packageShow(id: string) {
    return this.action("package_show", { id }, Package, "Invalid package_show metadata");
  }
  async findPackage(title: string): Promise<string> {
    const { results } = await this.action(
      "package_search",
      { q: `title:"${title}"`, rows: 10 },
      PackageSearch,
      "Package discovery was ambiguous or malformed; supply a package ID",
    );
    const [id, another] = results.flatMap((p) =>
      typeof p.title === "string" &&
      typeof p.id === "string" &&
      titleKey(p.title) === titleKey(title)
        ? [p.id]
        : [],
    );
    if (id === undefined || another !== undefined)
      throw new Error("No unique exact-title package; supply a package ID from the catalogue");
    return id;
  }
  async search(id: string, { limit, offset = 0, fields, sort }: SearchOptions) {
    if (limit > 0 && ++this.pagesUsed > MAX_PAGES)
      throw new Error("Hard page cap reached for this client run");
    const invalid = "Invalid datastore_search response";
    const data = await this.action(
      "datastore_search",
      { resource_id: id, fields: fields?.join(","), sort, limit, offset },
      Records,
      invalid,
    );
    if (data.records.length > limit) this.stop(invalid);
    if (fields && data.records.some((row) => fields.some((field) => !Object.hasOwn(row, field))))
      this.stop("API row is missing a requested fingerprint field");
    return data;
  }
}
