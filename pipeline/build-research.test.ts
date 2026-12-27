import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("a mistyped option stops the research build instead of building the private edition", () => {
  const dir = mkdtempSync(join(tmpdir(), "candef-build-"));
  const out = join(dir, "out");
  const build = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", "pipeline/build-research.ts", "--dir", dir, "--out", out, ...args],
      { encoding: "utf8" },
    );
  for (const [args, says] of [
    [["--audience=share"], "unknown option --audience=share"],
    [["--audience"], "--audience requires a value"],
    [["--audiense", "share"], "unknown option --audiense"],
  ] as const) {
    const { status, stderr } = build(...args);
    expect(stderr).toContain(says);
    expect(status).toBe(1);
  }
  expect(existsSync(out)).toBe(false);
  rmSync(dir, { recursive: true, force: true });
}, 30_000);
