/**
 * Verification reads (P-61, docs/VERIFICATION.md).
 *
 * For a source whose terms forbid keeping a copy, the page is read once and checked against the
 * key values of the records that cite it. Only these are kept, in research-cache/verification-
 * reads/<sourceId>.json: the page's raw and visible-text SHA-256, whether each value was found and
 * at which offset in the normalized text, and the entity name the page carries. No text, no
 * excerpt. robots.txt, logins, paywalls and CAPTCHAs are respected exactly as for captures
 * (`politeFetch`); a page that refuses or fails is recorded as such and never worked around.
 *
 * A read is bound to the record's content hash: editing the record voids it. Re-reading a page
 * replaces that source's entries for the records it covers.
 *
 * Pure matching lives in check/match.ts; this module only fetches, hashes and stores results.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Corpus } from "../../src/domain/schema/corpus";
import { AuthoringError } from "./authoring";
import { politeFetch, visibleText } from "./capture";
import { reviewUnits } from "./decisions";
import { entityInText, knownNames } from "./check/company";
import { normalize } from "./check/match";
import { recordParts, recordsById } from "./check/values";

/** A stored read. */
export type VerificationReadFile = Awaited<ReturnType<typeof verificationRead>>;

const sha = (d: Buffer | string) => createHash("sha256").update(d).digest("hex");

const readsDir = (cacheDir: string) => join(cacheDir, "verification-reads");

/** All verification reads in the cache, by source ID. */
export function loadReads(cacheDir: string): Map<string, VerificationReadFile> {
  const out = new Map<string, VerificationReadFile>();
  const dir = readsDir(cacheDir);
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    try {
      const v = JSON.parse(readFileSync(join(dir, f), "utf8")) as VerificationReadFile;
      if (v.format === "candef-verification-read") out.set(v.sourceId, v);
    } catch {
      // a damaged file is ignored: the record then has no read
    }
  }
  return out;
}

/** Plain text of a fetched or local page: HTML visible text, PDF via pdftotext, else as text. */
function textOf(bytes: Buffer, type: string): string {
  if (/pdf/.test(type)) {
    const dir = mkdtempSync(join(tmpdir(), "candef-read-"));
    try {
      const f = join(dir, "page.pdf");
      writeFileSync(f, bytes);
      return execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" });
    } catch {
      throw new AuthoringError("the page is a PDF and pdftotext is not available");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const raw = bytes.toString("utf8");
  return /html/.test(type) ? visibleText(raw) : raw;
}

async function fetchPage(url: string, doFetch: typeof fetch) {
  const { res, bytes, type } = await politeFetch(url, doFetch);
  if (!res.ok)
    throw new AuthoringError(`${url} answered HTTP ${res.status}; not read, not worked around`);
  return { bytes, type, status: res.status };
}

/**
 * Reads the source once and checks every record that cites it. Writes only the read file.
 * Returns it, with what was not found, so the caller can report.
 */
export async function verificationRead(
  corpus: Corpus,
  sourceId: string,
  options: {
    cacheDir: string;
    fetchImpl?: typeof fetch;
    /** Use this local file (a page the owner saved) instead of fetching; kept nowhere. */
    file?: { bytes: Buffer; type: string };
  },
) {
  const source = corpus.sources.find((s) => s.id === sourceId);
  if (!source) throw new AuthoringError(`unknown source ${sourceId}`);
  const { bytes, type, status } = options.file
    ? { ...options.file, status: null }
    : await fetchPage(source.url, options.fetchImpl ?? fetch);
  const readAt = new Date().toISOString();
  const text = normalize(textOf(bytes, type));
  const cited = recordsById(corpus);
  const units = reviewUnits(corpus, readAt.slice(0, 10)).flatMap(({ id, orgId, hash }) => {
    const parts = recordParts(cited.get(id)!);
    const mine = Array.isArray(parts)
      ? parts.filter((p) => p.evidence.some((e) => e.sourceId === sourceId))
      : [];
    const found = mine.map(({ part, kind, value, match }) => ({
      part,
      kind,
      value,
      ...match(text),
    }));
    return found.length ? [{ id, orgId, hash, parts: found }] : [];
  });
  const out = {
    format: "candef-verification-read",
    version: 1,
    sourceId,
    url: source.url,
    readAt,
    method: options.file ? "file" : "http",
    httpStatus: status,
    rawSha256: sha(bytes),
    textSha256: sha(text),
    /** Length of the normalized text (so a changed page is visible without keeping it). */
    textLength: text.length,
    /** Which of the organization's names the page carries, per organization ID. */
    entityNamed: Object.fromEntries(
      [...new Set(units.map((u) => u.orgId))].map((orgId) => [
        orgId,
        entityInText(
          text,
          knownNames(corpus, orgId).map((n) => n.name),
        ),
      ]),
    ),
    /** `hash`: the unit hash (decisions.ts) the read applies to; an edit to the record voids it. */
    records: Object.fromEntries(units.map(({ id, hash, parts }) => [id, { hash, parts }])),
  };
  const dir = readsDir(options.cacheDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sourceId}.json`), JSON.stringify(out, null, 2));
  return out;
}

/** The reads of a record's current version that together hold all `parts`; null when one is missing. */
export function readsHolding(
  record: { id: string; hash: string },
  parts: { part: string }[],
  reads: Map<string, VerificationReadFile>,
): VerificationReadFile[] | null {
  const current = [...reads.values()].filter((r) => r.records[record.id]?.hash === record.hash);
  const holding = parts.map(({ part }) =>
    current.find((r) => r.records[record.id]!.parts.some((x) => x.part === part && x.found)),
  );
  return holding.length && holding.every((r) => !!r) ? [...new Set(holding)] : null;
}
