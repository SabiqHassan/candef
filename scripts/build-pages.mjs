// Builds the GitHub Pages edition into pages-dist/: the real (approved-only) research data, the
// base path for /<repo>/, and the bring-your-own-key ask box.
//   node scripts/build-pages.mjs <repo-name>      (default: candef)
import { copyFileSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const repo = process.argv[2] || "candef";
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
rmSync("pages-dist", { recursive: true, force: true });
run("npm", ["run", "data:research"]);
run("npx", ["vite", "build", "--mode", "research", "--outDir", "pages-dist"], {
  VITE_BASE: `/${repo}/`,
  VITE_ASK_MODE: "browser",
});
// Ship only the snapshot the manifest points at (older ones are leftovers from earlier builds).
const dataDir = `pages-dist/data/research`;
const current = JSON.parse(readFileSync(`${dataDir}/manifest.json`, "utf8")).current;
for (const f of readdirSync(dataDir))
  if (/^snapshot..*.json$/.test(f) && f !== current) rmSync(`${dataDir}/${f}`);
// One small HTML file per address. GitHub Pages answers an unknown path with 404.html AND the status
// "404 Not Found", so without these files every shared company link looks broken to search engines,
// link previews and mail scanners. Pages serves company/<slug>.html at /company/<slug>.
const shell = readFileSync("pages-dist/index.html", "utf8");
const esc = (t) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const route = (path, title, description) => {
  const html = shell
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(
      /(<meta\s+name="description"\s+content=")[^"]*"/,
      (_, open) => `${open}${esc(description)}"`,
    );
  if (html === shell) throw new Error(`could not write the title of ${path}`);
  writeFileSync(`pages-dist/${path}.html`, html);
};
const snapshot = JSON.parse(readFileSync(`${dataDir}/${current}`, "utf8"));
mkdirSync("pages-dist/company", { recursive: true });
// Only what has a dossier (DossierPage.tsx): an investor's address answers "Company not found".
const hasDossier = (o) => o.scope === "universe" || (o.kind === "company" && !!o.lineage?.length);
for (const o of snapshot.organizations.filter(hasDossier))
  route(
    `company/${o.slug}`,
    `${o.name} dossier | CANDEF`,
    o.description?.value ??
      `${o.name}: documented investors, government agreements and sources on CANDEF.`,
  );
for (const slug of Object.keys(snapshot.redirects ?? {}))
  copyFileSync("pages-dist/index.html", `pages-dist/company/${slug}.html`);
route(
  "leads",
  "Leads from government data | CANDEF",
  "Canadian companies found in federal grants and contracts data, with sources.",
);
route(
  "methodology",
  "Coverage and method | CANDEF",
  "What CANDEF covers, how each claim is sourced and what is not known.",
);
copyFileSync("pages-dist/index.html", "pages-dist/404.html"); // single-page routing on GitHub Pages
writeFileSync("pages-dist/.nojekyll", "");
console.log(`Built pages-dist/ for https://<account>.github.io/${repo}/`);
