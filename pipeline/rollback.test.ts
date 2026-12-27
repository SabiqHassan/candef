import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compile } from "./compile/compile";
import { generateDemoCorpus } from "./demo/generate";
import { publishSnapshot } from "./publish";
import { rollback } from "./rollback";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const build = (dir: string, companies: number) =>
  publishSnapshot(
    dir,
    compile(generateDemoCorpus({ companies }), { today: "2026-10-13" }).snapshot!,
  );
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));

describe("snapshot rollback (D-18)", () => {
  it("re-points the manifest at the previous snapshot and can be reversed", () => {
    const dir = mkdtempSync(join(tmpdir(), "candef-rollback-"));
    dirs.push(dir);
    const first = build(dir, 20).file;
    const second = build(dir, 25).file;
    expect(manifest(dir).current).toBe(second);
    rollback(dir);
    expect(manifest(dir).current).toBe(first);
    expect(manifest(dir).previous[0]).toBe(second);
    rollback(dir); // reverse
    expect(manifest(dir).current).toBe(second);
  });
  it("refuses when there is nothing to roll back to, or the file is gone", () => {
    const dir = mkdtempSync(join(tmpdir(), "candef-rollback-"));
    dirs.push(dir);
    const first = build(dir, 20).file;
    expect(() => rollback(dir)).toThrow(/no previous/);
    build(dir, 25);
    unlinkSync(join(dir, first));
    expect(() => rollback(dir)).toThrow(/missing/);
    expect(existsSync(join(dir, manifest(dir).current))).toBe(true);
  });
});

describe("a flag given without its value", () => {
  it.each([
    ["rollback.ts", ["research", "--dir"]],
    ["build-preview.ts", ["--out"]],
    ["build-preview.ts", ["--companies"]],
  ])("%s %j fails and leaves the default folder alone", (script, args) => {
    const root = mkdtempSync(join(tmpdir(), "candef-flag-"));
    dirs.push(root);
    const served = join(root, "public", "data", "research");
    build(served, 20);
    build(served, 25);
    const before = manifest(served);
    mkdirSync(join(root, "research"));
    mkdirSync(join(root, "research-cache", "tiers"), { recursive: true });
    writeFileSync(
      join(root, "research-cache", "tiers", "tiers-x.json"),
      JSON.stringify({ batch: "b", records: [] }),
    );
    const tsx = createRequire(import.meta.url).resolve("tsx/cli");
    const run = spawnSync(process.execPath, [tsx, resolve("pipeline", script), ...args], {
      cwd: root,
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ERR_INVALID_ARG_TYPE");
    expect(manifest(served)).toEqual(before);
    expect(existsSync(join(root, ".preview"))).toBe(false);
  });
});
