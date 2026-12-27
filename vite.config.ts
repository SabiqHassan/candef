import { existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, loadEnv, type Plugin, type ResolvedConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { LeadsStart } from "./src/domain/leads/packed";
import { LEADS_FILE_VERSION } from "./src/domain/leads/siteTypes";

const DATASETS = ["demo", "research", "stress"] as const;
type Dataset = (typeof DATASETS)[number];

/**
 * Vite copies the public folder into the build. Each build must ship exactly one dataset: a
 * research (real) build never contains fixture or synthetic data, and a demo or stress build never
 * contains real research data. Every other dataset folder is removed after the build.
 *
 * The data file's name is known at build time, so the page can ask for it at once instead of after
 * the script and the manifest. The app still reads the manifest; a missing one just skips the hint.
 */
function shipDataset(dataset: Dataset): Plugin {
  let config: ResolvedConfig;
  return {
    name: "candef-dataset",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    // Lead data this build cannot read, or only half of it, stops the build instead of the visitor.
    buildStart() {
      const folder = resolve(config.publicDir, "data", dataset);
      const file = resolve(folder, "leads.json");
      if (!existsSync(file)) return;
      const { version, rest } = JSON.parse(readFileSync(file, "utf8")) as Partial<LeadsStart>;
      const again =
        "Write the leads data again: npm run leads:data (demo: npm run data:demo). Or delete that file: the site is then built without the leads page.";
      if (version !== LEADS_FILE_VERSION)
        this.error(
          `${file} has format ${version}, this build reads ${LEADS_FILE_VERSION}. ${again}`,
        );
      if (rest && !existsSync(resolve(folder, rest)))
        this.error(`${file} needs ${rest}, which is not beside it. ${again}`);
    },
    transformIndexHtml() {
      const folder = `data/${dataset}`;
      let current: unknown;
      try {
        const manifest = readFileSync(resolve(config.publicDir, folder, "manifest.json"), "utf8");
        ({ current } = JSON.parse(manifest) as { current?: unknown });
      } catch {
        return [];
      }
      if (typeof current !== "string") return [];
      const href = `${config.base}${folder}/${current}`;
      const attrs = { rel: "preload", as: "fetch", crossorigin: "", href };
      return [{ tag: "link", attrs, injectTo: "head" }];
    },
    closeBundle() {
      for (const other of DATASETS.filter((d) => d !== dataset)) {
        const folder = resolve(config.root, config.build.outDir, "data", other);
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const dataset = DATASETS.find((d) => d === env.VITE_DATASET) ?? "demo";
  const preview = mode === "localpreview";
  const local = {
    host: "127.0.0.1",
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:4300" },
  };
  return {
    // GitHub Pages serves a project site under /<repo>/: set VITE_BASE=/<repo>/ for that build.
    base: env.VITE_BASE || "/",
    plugins: [react(), shipDataset(dataset)],
    // The synthetic stress dataset never lives in public/: only the stress mode serves it. The local
    // preview of simulated approvals lives only in .preview/ (gitignored) and builds there too.
    publicDir: preview ? ".preview/public" : dataset === "stress" ? ".stress/public" : "public",
    server: { ...local, port: 5180 },
    preview: { ...local, port: 4190 },
    build: {
      ...(preview && { outDir: ".preview/site" }),
      // Keep the renderer vendor chunk separate for caching.
      rollupOptions: { output: { manualChunks: { three: ["three"] } } },
    },
  };
});
