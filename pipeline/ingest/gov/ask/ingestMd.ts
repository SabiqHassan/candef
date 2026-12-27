/**
 * Turns a chat tool's Markdown export (blocks "FILE chunk-NNN.txt" followed by lines
 * "NNN | yes|no|unsure | reason") into verdict files. A chunk is accepted only when every number
 * 1..N appears exactly once with a valid verdict; otherwise the whole chunk is rejected and nothing
 * is written for it, so it can be judged again.
 */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readManifest } from "./manual";
import { formatVerdictLines, stripMarkdownLinks, type TriageLine, type Verdict } from "./triage";

interface Block {
  /** Verdict lines in order of appearance. */
  lines: TriageLine[];
  /** Lines that start like a verdict line but cannot be parsed. */
  malformed: string[];
}

/** Removes links, bold/code marks and quote or bullet prefixes so a line can be matched. */
const clean = (raw: string) =>
  stripMarkdownLinks(raw)
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*(?:>\s*)*(?:[-*]\s+)?/, "")
    .trim();

/** The verdict blocks of an export by chunk file name, and whether it says web search was used. */
export function parseExport(text: string) {
  const blocks = new Map<string, Block>();
  let webSearch: "yes" | "no" | null = null;
  let current: Block | undefined;
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = clean(raw);
    const search = /web search used:?\s*(yes|no)/i.exec(line)?.[1]!.toLowerCase();
    if (search) {
      if (webSearch !== "yes") webSearch = search as "yes" | "no";
      continue;
    }
    const file = /^file\s*:?\s*(\S+)$/i
      .exec(line)?.[1]!
      .replace(/[,.:;]+$/, "")
      .toLowerCase();
    if (file !== undefined) {
      current = blocks.get(file) ?? { lines: [], malformed: [] };
      blocks.set(file, current);
      continue;
    }
    const m = /^(\d{1,6})\s*\|\s*(yes|no|unsure)\s*\|\s*(\S.*)$/i.exec(line);
    if (m)
      current?.lines.push({
        n: Number(m[1]),
        verdict: m[2]!.toLowerCase() as Verdict,
        reason: m[3]!.trim(),
      });
    else if (/^\d{1,6}\s*\|/.test(line))
      current?.malformed.push(`line ${i + 1}: "${line.slice(0, 80)}"`);
  }
  return { blocks, webSearch };
}

/** "1-3, 7": the numbers in order, with runs shortened. */
function ranges(numbers: number[]): string {
  const runs: number[][] = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && run.at(-1) === n - 1) run.push(n);
    else runs.push([n]);
  }
  const text = runs.map((r) => (r.length > 1 ? `${r[0]}-${r.at(-1)}` : r[0])).join(", ");
  return text.length > 200 ? `${text.slice(0, 200)}... (${numbers.length} numbers)` : text;
}

/** Checks one chunk's lines against its company count; returns the reasons it fails (empty = ok). */
export function validateChunk({ lines, malformed }: Block, size: number): string[] {
  const count = new Map<number, number>();
  for (const { n } of lines) count.set(n, (count.get(n) ?? 0) + 1);
  const numbers = [...count.keys()];
  const missing = Array.from({ length: size }, (_, i) => i + 1).filter((n) => !count.has(n));
  const repeated = numbers.filter((n) => count.get(n)! > 1);
  const extra = numbers.filter((n) => n < 1 || n > size);
  const more = malformed.length > 5 ? `; and ${malformed.length - 5} more` : "";
  return [
    missing.length && `missing numbers ${ranges(missing)}`,
    repeated.length && `duplicated numbers ${ranges(repeated)}`,
    extra.length && `numbers outside 1-${size}: ${ranges(extra)}`,
    malformed.length &&
      `malformed lines in the export (${malformed.slice(0, 5).join("; ")}${more})`,
  ].filter((reason) => typeof reason === "string");
}

export async function ingestMarkdown(dir: string, mdText: string, force = false) {
  const { chunks } = await readManifest(dir);
  const { blocks, webSearch } = parseExport(mdText);
  const accepted: string[] = [];
  const rejected: { chunk: string; reasons: string[] }[] = [];
  const notPresent: string[] = [];
  const skippedExisting: string[] = [];
  for (const c of chunks) {
    const block = blocks.get(c.file);
    const reasons = block ? validateChunk(block, c.keys.length) : [];
    if (!block) notPresent.push(c.file);
    else if (reasons.length) rejected.push({ chunk: c.file, reasons });
    else if (existsSync(join(dir, c.verdictFile)) && !force) skippedExisting.push(c.verdictFile);
    else {
      await writeFile(join(dir, c.verdictFile), formatVerdictLines(block.lines));
      accepted.push(c.file);
    }
  }
  const known = new Set(chunks.map((c) => c.file));
  const unknown = [...blocks.keys()].filter((k) => !known.has(k));
  return { accepted, rejected, unknown, notPresent, skippedExisting, webSearch };
}

export function ingestReport(r: Awaited<ReturnType<typeof ingestMarkdown>>): string {
  const counted = (files: string[]) =>
    `${files.length}${files.length ? ` (${files.join(", ")})` : ""}`;
  return [
    `accepted: ${counted(r.accepted)}`,
    `rejected: ${r.rejected.length}`,
    ...r.rejected.map((x) => `  ${x.chunk}: ${x.reasons.join(" | ")}`),
    r.skippedExisting.length && `not overwritten (use --force): ${r.skippedExisting.join(", ")}`,
    r.unknown.length && `unknown chunk names in the export: ${r.unknown.join(", ")}`,
    `not present in the export: ${counted(r.notPresent)}`,
    r.webSearch === "yes" &&
      "WARNING: the export says web search was used; the judge may have used outside knowledge",
    r.webSearch === null && 'note: no "web search used" line found',
  ]
    .filter(Boolean)
    .join("\n");
}
