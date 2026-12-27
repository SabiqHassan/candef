/**
 * `candef capture` (M3-B2): one polite, permitted retrieval of a source into research-cache/.
 *
 * Refuses unless a human has recorded `permissions.capture: allowed` after reading the site's terms
 * (D-15: unknown ⇒ denied); honours robots.txt; identifies CANDEF in its user agent; stores the bytes
 * outside Git; records an immutable Capture entry (raw + normalized-text SHA-256) in the source file.
 */
import { createHash, hash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Capture, Fingerprint } from "../../src/domain/schema/corpus";
import { appendToList, AuthoringError, editYaml, loadValid, ulid } from "./authoring";
import { isCosmeticRedirect } from "./links";

export const USER_AGENT = "CANDEF-research/0.1 (+private non-commercial research; robots-aware)";
const MAX_BYTES = 15 * 1024 * 1024;

/** A robots.txt path pattern: prefix match, `*` wildcard, trailing `$` anchors the end. */
function ruleRegex(pattern: string): RegExp {
  const body = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("\\*", ".*")
    .replace(/\\\$$/, "$");
  return new RegExp(`^${body}`);
}

/** robots.txt (RFC 9309 subset): groups by user agent, longest matching Allow/Disallow wins. */
export function robotsAllows(robotsTxt: string, userAgent: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; pattern: string }[] }[] = [];
  let lastWasAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(raw.replace(/#.*/, "").trim());
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!;
    if (key === "user-agent") {
      if (!lastWasAgent) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && value)
      groups.at(-1)?.rules.push({ allow: key === "allow", pattern: value });
    lastWasAgent = key === "user-agent";
  }
  const product = userAgent.split("/")[0]!.toLowerCase();
  const group =
    groups.find((g) => g.agents.some((a) => a !== "*" && product.includes(a))) ??
    groups.find((g) => g.agents.includes("*"));
  const [best] = (group?.rules ?? [])
    .filter((rule) => ruleRegex(rule.pattern).test(path))
    .sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow));
  return best?.allow ?? true;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Visible text for change detection: scripts, styles and tags removed, entities decoded, whitespace collapsed. */
export function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) =>
      e.startsWith("#")
        ? String.fromCodePoint(Number(`0${e.slice(1)}`)) // "#x41" reads as 0x41, "#65" as 065
        : (ENTITIES[e.toLowerCase()] ?? all),
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** `path` relative to `dir`, or null when it is not inside it. */
function insideOf(dir: string, path: string): string | null {
  const rel = relative(resolve(dir), resolve(path));
  return !rel || rel.startsWith("..") || isAbsolute(rel) ? null : rel;
}

/**
 * The source, if its recorded permissions allow keeping a copy in `cacheDir`, which must be outside
 * research/.
 */
function capturable(root: string, sourceId: string, cacheDir: string) {
  // `relative` ignores letter case on Windows, as the file system does.
  if (!relative(root, cacheDir) || insideOf(root, cacheDir))
    throw new AuthoringError(
      "the capture cache must be outside research/ (captures never enter Git)",
    );
  const found = loadSource(root, sourceId);
  const permission = found.source.permissions?.capture ?? "unknown";
  if (permission !== "allowed")
    throw new AuthoringError(
      `capture permission for ${sourceId} is "${permission}". Read the site's terms, then record permissions.capture: allowed (and the basis). If the terms do not allow keeping a copy, use \`candef fingerprint\` (hashes only).`,
    );
  return found;
}

function loadSource(root: string, sourceId: string) {
  const { corpus, origins } = loadValid(root);
  const source = corpus.sources.find((s) => s.id === sourceId);
  if (!source) throw new AuthoringError(`unknown source ${sourceId}`);
  return { source, file: join(root, origins.get(sourceId)!.file) };
}

/** Polite, robots-aware retrieval shared by capture and fingerprint. */
export async function politeFetch(sourceUrl: string, doFetch: typeof fetch) {
  const url = new URL(sourceUrl);
  const headers = { "user-agent": USER_AGENT };
  const robots = await doFetch(new URL("/robots.txt", url), {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  if (robots.ok && !robotsAllows(await robots.text(), USER_AGENT, url.pathname + url.search))
    throw new AuthoringError(`robots.txt disallows ${url.pathname} for CANDEF`);
  if (robots.status >= 500)
    throw new AuthoringError(`robots.txt unavailable (HTTP ${robots.status}); not capturing`);
  const res = await doFetch(url, {
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new AuthoringError(`response larger than ${MAX_BYTES} bytes`);
  const type = res.headers.get("content-type") ?? "";
  const moved = Boolean(res.url) && !isCosmeticRedirect(url.toString(), res.url);
  return { res, bytes, type, availability: !res.ok ? "unavailable" : moved ? "moved" : "ok" };
}

/** Fetches a source and returns its bytes with what is recorded about them. */
async function retrieve(url: string) {
  const { res, bytes, type, availability } = await politeFetch(url, fetch);
  const now = new Date();
  // Change detection hashes the visible text of HTML and the decoded text of other text types.
  let textSha256: string | null = null;
  if (/html/.test(type)) textSha256 = hash("sha256", visibleText(bytes.toString("utf8")));
  else if (/text|json|csv/.test(type)) textSha256 = hash("sha256", bytes.toString("utf8"));
  return {
    bytes,
    type,
    ulid: ulid(now.getTime()),
    retrievedAt: now.toISOString(),
    hashes: { httpStatus: res.status, rawSha256: hash("sha256", bytes), textSha256 },
    status: { availability, lastCheckedAt: now.toISOString() },
  };
}

/** Records an entry in the source file, with the link status when the source was just visited. */
function record(
  file: string,
  field: "captures" | "fingerprints",
  entry: object,
  status: Record<string, string> = {},
) {
  editYaml(file, (doc) => {
    appendToList(file, doc, field, entry);
    for (const [k, v] of Object.entries(status)) doc.set(k, v);
  });
}

export async function captureSource(
  root: string,
  sourceId: string,
  /** research-cache/ directory. */
  { cacheDir }: { cacheDir: string },
): Promise<Capture> {
  const { source, file } = capturable(root, sourceId, cacheDir);
  const got = await retrieve(source.url);
  const ext =
    ["html", "pdf", "json", "csv"].find((t) => got.type.includes(t)) ??
    (got.type.includes("text") ? "txt" : "bin");
  const id = `cap_${got.ulid}`;
  const path = `captures/${sourceId}/${id}.${ext}`;
  mkdirSync(join(cacheDir, "captures", sourceId), { recursive: true });
  writeFileSync(join(cacheDir, path), got.bytes);
  const capture: Capture = {
    id,
    retrievedAt: got.retrievedAt,
    method: "http",
    ...got.hashes,
    path,
  };
  record(file, "captures", capture, got.status);
  return capture;
}

/**
 * Hashes only (D-15 initial mode): retrieves the page politely, records its raw and visible-text
 * SHA-256 and keeps no bytes. For sources whose terms are silent on, or prohibit, keeping a copy.
 */
export async function fingerprintSource(root: string, sourceId: string): Promise<Fingerprint> {
  const { source, file } = loadSource(root, sourceId);
  const got = await retrieve(source.url);
  const entry = { id: `fp_${got.ulid}`, retrievedAt: got.retrievedAt, ...got.hashes };
  record(file, "fingerprints", entry, got.status);
  return entry;
}

/** Streams a file's SHA-256 (the TBS CSVs are several gigabytes). */
export async function sha256File(path: string): Promise<string> {
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(path)) sha.update(chunk as Buffer);
  return sha.digest("hex");
}

/**
 * Registers a file already saved inside research-cache/ as a capture of a source (browser saves of
 * script-rendered pages, official PDFs, the bulk TBS CSVs). The file stays where it is; only its
 * hashes and cache-relative path are recorded. Same permission rule as `captureSource`.
 */
export async function registerLocalCapture(
  root: string,
  sourceId: string,
  filePath: string,
  options: {
    cacheDir: string;
    /** browser: saved from a browser session (script-rendered pages); manual: any other human save. */
    method: "browser" | "manual";
    /**
     * The text a reviewer reads, for formats whose bytes are not text (a PDF's extracted text, or a
     * browser's rendered visible text). Must also be inside the cache; its SHA-256 is the textSha256.
     */
    textFile?: string;
    /** When the file was retrieved (defaults to the file's modification time). */
    retrievedAt?: string;
  },
): Promise<Capture> {
  const { cacheDir, method, textFile } = options;
  const { file } = capturable(root, sourceId, cacheDir);
  const inCache = (path: string) => {
    const rel = insideOf(cacheDir, path);
    if (!rel)
      throw new AuthoringError(`${path} must be inside the capture cache (${resolve(cacheDir)})`);
    if (!existsSync(path)) throw new AuthoringError(`${path} does not exist`);
    return rel.replaceAll("\\", "/");
  };
  const path = inCache(filePath);
  const rawSha256 = await sha256File(filePath);
  let textSha256: string | null = null;
  if (textFile) {
    inCache(textFile);
    textSha256 = await sha256File(textFile);
  } else if (/\.html?$/i.test(path))
    textSha256 = hash("sha256", visibleText(readFileSync(filePath, "utf8")));
  // A plain-text file is its own text; hashing the bytes avoids decoding gigabytes into memory.
  else if (/\.(csv|txt|json|md)$/i.test(path)) textSha256 = rawSha256;
  const capture: Capture = {
    id: `cap_${ulid()}`,
    retrievedAt: options.retrievedAt ?? statSync(filePath).mtime.toISOString(),
    method,
    httpStatus: null,
    rawSha256,
    textSha256,
    path,
  };
  record(file, "captures", capture);
  return capture;
}
