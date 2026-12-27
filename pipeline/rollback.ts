/**
 * Snapshot rollback (ARCHITECTURE §8, D-18): re-points manifest.json at the previous snapshot.
 * Usage: npm run data:rollback -- <demo|research> [--dir public/data/<dataset>]
 *
 * Snapshots are content-addressed and immutable, so rolling back only switches the pointer. The
 * snapshot rolled away from stays at the front of `previous`, so the step can be reversed.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Snapshot, SnapshotManifest } from "../src/domain/schema/snapshot";
import { arg } from "./arg";
import { pointManifestAt, readManifest } from "./publish";

export function rollback(outDir: string): SnapshotManifest {
  const m = readManifest(outDir);
  if (!m) throw new Error(`no manifest in ${outDir}`);
  const [target, ...rest] = m.previous;
  if (!target) throw new Error("no previous snapshot to roll back to");
  const file = join(outDir, target);
  if (!existsSync(file))
    throw new Error(`previous snapshot ${target} is missing; not rolling back`);
  const { meta } = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
  return pointManifestAt(outDir, target, meta, [m.current, ...rest]);
}

if (process.argv[1]?.endsWith("rollback.ts")) {
  const dataset = process.argv[2];
  if (dataset !== "demo" && dataset !== "research") {
    console.error("usage: npm run data:rollback -- <demo|research> [--dir <dir>]");
    process.exit(1);
  }
  // `--dir` without a value must fail, not roll back the default folder.
  const dir = resolve(
    process.argv.includes("--dir") ? arg("--dir")! : join("public", "data", dataset),
  );
  try {
    const m = rollback(dir);
    console.log(
      `${dataset}: now serving ${m.current} (built ${m.builtAt}); previous: ${m.previous.join(", ")}`,
    );
  } catch (e) {
    console.error(`rollback refused: ${(e as Error).message}`);
    process.exit(1);
  }
}
