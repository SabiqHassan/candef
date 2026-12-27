/**
 * Link checking (ARCHITECTURE §5 "Staleness", mechanism 1): updates each source's `availability`
 * and `lastCheckedAt`. Content freshness is a separate mechanism (the research ledger's next_review).
 *
 * Polite by construction: robots.txt is honoured, CANDEF identifies itself, requests are sequential
 * with a per-host pause, and no content is stored. A transient failure (5xx, timeout, network) is
 * recorded as `unknown`, never as `unavailable`: only 404/410 mark a source as gone.
 */
import { join } from "node:path";
import { AuthoringError, editYaml, loadValid } from "./authoring";
import { robotsAllows, USER_AGENT } from "./capture";

type Availability = "ok" | "moved" | "unavailable" | "unknown";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A redirect that only normalises the address (http to https, `www.`, a trailing slash, letter
 * case, a fragment) leaves the same page at the same place: not "moved". Found when the first real
 * run labelled 30 of 107 healthy sources "moved".
 */
export function isCosmeticRedirect(from: string, to: string): boolean {
  if (!URL.canParse(from) || !URL.canParse(to)) return false;
  const key = (address: string) => {
    const u = new URL(address);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "").toLowerCase()}${u.search}`;
  };
  return key(from) === key(to);
}

/**
 * Many sites answer a missing page by redirecting to a generic error page that itself returns HTTP
 * 200 (a "soft 404"; canada.ca does). That is a gone source, not a healthy one.
 */
export function isErrorPageAddress(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const path = new URL(address).pathname.toLowerCase();
  return (
    /\/(404|not-?found|page-?not-?found|error|errors)(\/|\.html?|\.aspx?|\.php)?(\/.*)?$/.test(
      path,
    ) && !path.includes("/news/")
  );
}

/** Polite requests: robots.txt read once per site, and a pause between two requests to one host. */
function visitor(perHostDelayMs: number) {
  const lastHit = new Map<string, number>();
  const robots = new Map<string, string | null>();
  const visit = async (url: URL, timeoutMs: number, method = "GET") => {
    const wait = (lastHit.get(url.host) ?? 0) + perHostDelayMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastHit.set(url.host, Date.now());
    return fetch(url, {
      method,
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
  };
  return {
    async allowed(url: URL) {
      if (!robots.has(url.origin)) {
        const r = await visit(new URL("/robots.txt", url), 15_000);
        robots.set(url.origin, r.ok ? await r.text() : null);
      }
      return robotsAllows(robots.get(url.origin) ?? "", USER_AGENT, url.pathname + url.search);
    },
    /** Status and final address only: no content is read. */
    async status(url: URL, method: "HEAD" | "GET") {
      const res = await visit(url, 20_000, method);
      await res.body?.cancel();
      return res;
    },
  };
}

async function checkLink(
  url: URL,
  { allowed, status }: ReturnType<typeof visitor>,
): Promise<{ availability: Availability; detail: string }> {
  if (!(await allowed(url)))
    return { availability: "unknown", detail: "not checked: robots.txt disallows" };
  const redirected = (r: Response) => r.url !== url.toString();
  const moved = (r: Response) => !isCosmeticRedirect(url.toString(), r.url);
  let res = await status(url, "HEAD");
  if (res.status === 405 || res.status === 501) res = await status(url, "GET");
  let gone = res.status === 404 || res.status === 410;
  let note = "";
  if (res.ok && moved(res) && isErrorPageAddress(res.url)) {
    // One odd answer proves nothing (canada.ca answered a rapid batch with its error page and
    // served the same address normally minutes later). Ask again, separately, before judging.
    const again = await status(url, "GET");
    gone = again.ok && redirected(again) && isErrorPageAddress(again.url);
    if (gone) note = " (an error page on a second request too: the source is gone)";
    else {
      res = again;
      if (!res.ok) note = " (first request was redirected to an error page; not confirmed)";
      gone = res.status === 404 || res.status === 410;
    }
  }
  let availability: Availability = "unknown";
  if (gone) availability = "unavailable";
  else if (res.ok) availability = moved(res) ? "moved" : "ok";
  return {
    availability,
    detail: `HTTP ${res.status}${redirected(res) ? ` → ${res.url}` : ""}${note}`,
  };
}

export async function checkLinks(
  root: string,
  options: {
    ids?: string[];
    /** Minimum pause between two requests to the same host (ms). */
    perHostDelayMs?: number;
    now?: Date;
  } = {},
) {
  const { corpus, origins } = loadValid(root);
  const { ids, perHostDelayMs = 1500, now = new Date() } = options;
  const unknown = ids?.find((id) => !corpus.sources.some((s) => s.id === id));
  if (unknown) throw new AuthoringError(`unknown source ${unknown}`);

  const web = visitor(perHostDelayMs);
  const results: { sourceId: string; availability: Availability; detail: string }[] = [];
  for (const s of corpus.sources) {
    if (ids && !ids.includes(s.id)) continue;
    const found = await checkLink(new URL(s.url), web).catch((e: Error) => ({
      availability: "unknown" as const,
      detail: `request failed: ${e.message}`,
    }));
    results.push({ sourceId: s.id, ...found });
    editYaml(join(root, origins.get(s.id)!.file), (doc) => {
      doc.set("availability", found.availability);
      doc.set("lastCheckedAt", now.toISOString());
    });
  }
  return results;
}
