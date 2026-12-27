/**
 * Shared snapshot publishing for the demo and research builds (ARCHITECTURE §8).
 *
 * Writes a content-addressed `snapshot.<hash>.json` and atomically re-points `manifest.json`
 * (each file is replaced with write-then-rename, so a crash never leaves a torn file),
 * keeping the previous snapshots for rollback.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import type { Snapshot, SnapshotManifest } from "../src/domain/schema/snapshot";
import { writeFileAtomic } from "./atomic";
import { LAYOUT_VERSION } from "./compile/layout";
import type { GateFailure } from "./compile/quality";

export type Positions = Record<string, [number, number, number]>;

export function readManifest(outDir: string): SnapshotManifest | null {
  const path = join(outDir, "manifest.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/** Makes `current` the snapshot the site serves: this is the publish step. */
export function pointManifestAt(
  outDir: string,
  current: string,
  { schemaVersion, isDemo, builtAt }: Snapshot["meta"],
  previous: string[],
): SnapshotManifest {
  const manifest = {
    current,
    schemaVersion,
    isDemo,
    builtAt,
    previous: previous.slice(0, 3),
  };
  writeFileAtomic(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

/** Company positions from the current snapshot, reused only within the same layout version (D-07). */
export function readPreviousPositions(outDir: string): Positions | undefined {
  const manifest = readManifest(outDir);
  const file = manifest && join(outDir, manifest.current);
  if (!file || !existsSync(file)) return undefined;
  const { graph } = JSON.parse(readFileSync(file, "utf8")) as Partial<Snapshot>;
  if (graph?.layout?.version !== LAYOUT_VERSION) return undefined;
  return Object.fromEntries(Object.entries(graph.positions).filter(([id]) => !id.includes(":")));
}

/** A preview snapshot (simulated approvals) may only be written under a `.preview` folder. */
export function assertPreviewTarget(outDir: string, snap: Pick<Snapshot, "meta">): void {
  const inPreview = resolve(outDir).split(/[\\/]/).includes(".preview");
  if (snap.meta.preview && !inPreview)
    throw new Error(
      `refusing to write a preview snapshot (simulated approvals) outside .preview/: ${outDir}`,
    );
  if (snap.meta.preview && snap.meta.audience === "share")
    throw new Error("refusing a share build of a preview snapshot");
}

export function publishSnapshot(outDir: string, snap: Snapshot) {
  assertPreviewTarget(outDir, snap);
  mkdirSync(outDir, { recursive: true });
  const json = JSON.stringify(snap);
  const file = `snapshot.${snap.meta.contentHash}.json`;
  writeFileAtomic(join(outDir, file), json);
  const old = readManifest(outDir);
  const previous = old ? [old.current, ...old.previous].filter((f) => f !== file) : [];
  pointManifestAt(outDir, file, snap.meta, previous);
  return { file, bytes: Buffer.byteLength(json), gzipBytes: gzipSync(json).length };
}

/** Ends a build that must not be published, naming the first records of each failure. */
export function refuseBuild(failures: GateFailure[], shown = 8): never {
  for (const f of failures)
    console.error(`GATE FAILED [${f.gate}] ${f.message}: ${f.ids.slice(0, shown).join(", ")}`);
  process.exit(1);
}
