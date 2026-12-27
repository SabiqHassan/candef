/**
 * Manual judging (a person, or a Claude session, with no API): profiles are exported as chunk files
 * of numbered text; the judge writes verdict files in the TRIAGE_INSTRUCTIONS format; the verdicts
 * are imported back and combined with the safety net. Numbers restart at 1 in every chunk and a
 * manifest maps them to companies, so a judge sees nothing but the profile text.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CompanyProfile } from "./profiles";
import type { KnownNumbers } from "./signals";
import { finalise, formatProfile, parseVerdictLines, TRIAGE_INSTRUCTIONS } from "./triage";

interface Manifest {
  chunkSize: number;
  chunks: { file: string; verdictFile: string; keys: string[] }[];
}

export const readManifest = async (dir: string) =>
  JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Manifest;

export async function exportChunks(
  profiles: CompanyProfile[],
  dir: string,
  chunkSize: number,
): Promise<Manifest> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "INSTRUCTIONS.md"), `${TRIAGE_INSTRUCTIONS}\n`);
  const manifest: Manifest = { chunkSize, chunks: [] };
  for (let i = 0; i < profiles.length; i += chunkSize) {
    const part = profiles.slice(i, i + chunkSize);
    const id = String(manifest.chunks.length + 1).padStart(3, "0");
    const file = `chunk-${id}.txt`;
    await writeFile(join(dir, file), part.map((p, j) => formatProfile(p, j + 1)).join("\n\n"));
    manifest.chunks.push({ file, verdictFile: `verdicts-${id}.txt`, keys: part.map((p) => p.key) });
  }
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

/** A chunk's verdict file, or null when it has not been judged. */
const readVerdicts = async (dir: string, file: string) =>
  existsSync(join(dir, file)) ? readFile(join(dir, file), "utf8") : null;

/** Reads every verdict file named in the manifest; a missing company becomes "unsure". */
export async function importVerdicts(
  dir: string,
  profiles: CompanyProfile[],
  known?: KnownNumbers,
) {
  const byKey = new Map(profiles.map((p) => [p.key, p]));
  const records = [];
  let missing = 0;
  for (const chunk of (await readManifest(dir)).chunks) {
    const verdicts = parseVerdictLines((await readVerdicts(dir, chunk.verdictFile)) ?? "");
    const answers = new Map(verdicts.map((l) => [l.n, l]));
    for (const [j, key] of chunk.keys.entries()) {
      const p = byKey.get(key);
      if (!p) throw new Error(`profile ${key} is in the manifest but not in the profiles file`);
      const answer = answers.get(j + 1);
      if (!answer) missing++;
      records.push(finalise(p, answer, "manual", known));
    }
  }
  return { records, missing };
}

/**
 * Which chunks still need a verdict file. A chunk is complete when its verdict file has one line per
 * company; a shorter file is "partial" and the judge should redo that chunk.
 */
export async function chunkStatus(dir: string) {
  const { chunks } = await readManifest(dir);
  const pending: string[] = [];
  const partial: string[] = [];
  for (const c of chunks) {
    const verdicts = await readVerdicts(dir, c.verdictFile);
    const lines = verdicts?.split("\n").filter((l) => l.trim()) ?? [];
    if (verdicts !== null && lines.length >= c.keys.length) continue;
    pending.push(c.file);
    if (verdicts !== null) partial.push(c.verdictFile);
  }
  return { total: chunks.length, done: chunks.length - pending.length, pending, partial };
}
