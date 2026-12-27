/** What the owner is told when the leads page's data cannot be written or is of an earlier format. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterEach, expect, it, vi } from "vitest";

const folder = mkdtempSync(join(tmpdir(), "site-data-"));
const file = join(folder, "data/research/leads.json");
const argv = process.argv;
afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

it("without a lead index, says whether earlier data stays; a build that cannot read it says what to do", async () => {
  const print = vi.spyOn(console, "log").mockImplementation(() => {});
  const write = async () => {
    process.argv = [...argv.slice(0, 2), "--index", join(folder, "none"), "--out", file];
    vi.resetModules();
    await import("./siteDataCli");
    return print.mock.lastCall![0] as string;
  };
  expect(await write()).toMatch(/none; the leads page will be absent from this build$/);
  mkdirSync(join(folder, "data/research"), { recursive: true });
  writeFileSync(file, '{"version":1}');
  expect(await write()).toContain(`none; the earlier ${file} stays as it is`);
  expect(readFileSync(file, "utf8")).toBe('{"version":1}');

  const site = { mode: "research", publicDir: folder, logLevel: "silent", build: { write: false } };
  await expect(build(site as Parameters<typeof build>[0])).rejects.toThrow(
    /has format 1, this build reads 2.*npm run leads:data.*delete that file/,
  );
});
