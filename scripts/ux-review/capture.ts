/**
 * Builds the UX-review bundle: screenshots of the FICTIONAL DEMO build plus the approved brief.
 *
 *   npx tsx scripts/ux-review/capture.ts [--id <bundle id>]
 *
 * Output: research-cache/ux-review/<id>/ (gitignored)
 *   screenshots/*.png   demo-data screenshots only
 *   brief.md            copy of docs/ux-review/brief.md (the only text that is ever sent)
 *   manifest.json       file list with SHA-256, build mode, and the demo-data check result
 *
 * Safety: the demo app is built into its own folder, and every capture is preceded by a check that
 * the loaded snapshot is the fictional demo (meta.isDemo === true). Nothing from research/ is read.
 * This script never contacts Antigravity; scripts/ux-review/run.ts does, after validating the bundle.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { build, preview } from "vite";
import { arg } from "../../pipeline/arg";
import type { OrgView, Snapshot, SnapshotManifest } from "../../src/domain/schema/snapshot";
import { APPROVED_BRIEF, bundleFiles, bundleFolder, type BundleManifest } from "./bundle";

process.chdir(resolve(import.meta.dirname, "../.."));
const PORT = 4192;
const BASE = `http://127.0.0.1:${PORT}`;

const id = arg("--id") ?? new Date().toISOString().slice(0, 10);
const out = bundleFolder(id);

/** The snapshot the app under capture is serving; refuses anything but the fictional demo. */
async function demoSnapshot(): Promise<Snapshot> {
  const data = async (file: string) => (await fetch(`${BASE}/data/demo/${file}`)).json();
  const { current }: SnapshotManifest = await data("manifest.json");
  const snapshot: Snapshot = await data(current);
  if (snapshot.meta.isDemo !== true)
    throw new Error("Refusing to capture: the loaded snapshot is not the fictional demo");
  return snapshot;
}

interface Shot {
  name: string;
  path: (company: OrgView) => string;
  mobile?: true;
  fullPage?: true;
  /** Selector to hover before the picture is taken. */
  hover?: string;
}

const home = () => "/";
const list = () => "/?view=list";
const methodology = () => "/methodology";
const dossier = (company: OrgView) => `/company/${company.slug}`;

const SHOTS: Shot[] = [
  { name: "01-explorer-capital-desktop", path: home },
  { name: "02-explorer-government-desktop", path: () => "/?lens=contracts" },
  { name: "03-explorer-industry-desktop", path: () => "/?lens=industry" },
  { name: "04-explorer-selection-card-desktop", path: (company) => `/?sel=${company.id}` },
  { name: "05-explorer-list-view-desktop", path: list },
  { name: "06-dossier-top-desktop", path: dossier },
  { name: "07-dossier-full-desktop", path: dossier, fullPage: true },
  {
    name: "08-dossier-citation-popover-desktop",
    path: dossier,
    hover: "[data-source-chip]",
  },
  { name: "09-methodology-desktop", path: methodology, fullPage: true },
  { name: "10-explorer-capital-mobile", path: home, mobile: true },
  { name: "11-explorer-list-mobile", path: list, mobile: true },
  { name: "12-dossier-mobile", path: dossier, mobile: true, fullPage: true },
  { name: "13-methodology-mobile", path: methodology, mobile: true, fullPage: true },
];

/** The demo company with the most rounds and agreements. */
function busiestCompany({ organizations, agreements }: Snapshot): OrgView {
  const records = (o: OrgView) =>
    (o.financing?.roundsKnown ?? 0) +
    agreements.filter((a) => a.parties.some((p) => p.orgId === o.id)).length;
  return organizations
    .filter((o) => o.scope === "universe")
    .sort((a, b) => records(b) - records(a))[0]!;
}

async function capture() {
  const chrome = existsSync(`${process.env.ProgramFiles}/Google/Chrome/Application/chrome.exe`);
  const browser = await chromium.launch({
    channel: chrome ? "chrome" : "msedge",
    args: ["--enable-gpu"],
  });
  const page = await browser.newPage();
  const company = busiestCompany(await demoSnapshot());
  for (const { name, path, mobile, fullPage, hover } of SHOTS) {
    const size = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    // The app shell scrolls inside its own container, so a full-page shot is a tall viewport.
    await page.setViewportSize(fullPage ? { ...size, height: 3400 } : size);
    await page.goto(BASE + path(company));
    await demoSnapshot();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1200); // let the 3D scene settle
    if (hover) {
      await page.locator(hover).first().hover();
      await page.waitForTimeout(250);
    }
    await page.screenshot({ path: join(out, "screenshots", `${name}.png`) });
    console.log("captured", name);
  }
  await browser.close();
}

async function main() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "screenshots"), { recursive: true });

  // 1. Demo data + a demo-only production build in a private folder.
  const demo = spawnSync("npm run data:demo", { stdio: "inherit", shell: true });
  if (demo.status !== 0) throw new Error("npm run data:demo failed");
  const outDir = bundleFolder("dist-demo");
  await build({ build: { outDir, emptyOutDir: true } });
  const server = await preview({ build: { outDir }, preview: { port: PORT } });
  try {
    await capture();
  } finally {
    await server.close();
  }

  // 2. The approved brief is copied verbatim; it is the only text bundled.
  copyFileSync(APPROVED_BRIEF, join(out, "brief.md"));
  const manifest: BundleManifest = {
    id,
    dataMode: "demo-fictional",
    createdAt: new Date().toISOString(),
    files: bundleFiles(out),
  };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`bundle ready: ${resolve(out)} (${manifest.files.length} files)`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
