/**
 * Sends an approved UX-review bundle to Google Antigravity (`agy`) for an independent review.
 *
 *   npx tsx scripts/ux-review/run.ts --id <bundle id> [--dry-run] [--model gemini-3.8-flash-high]
 *
 * Guard rails (P-39, docs/UX_REVIEW.md):
 *   - Input is only research-cache/ux-review/<id>/ made by capture.ts: demo-data PNG screenshots and
 *     the approved docs/ux-review/brief.md. The manifest must say dataMode "demo-fictional", list
 *     every file with its SHA-256, and match the folder exactly.
 *   - The bundle is copied to a fresh temp folder outside the repository; agy runs there, read-only
 *     (`--mode plan --sandbox`). It never sees the repository, research/, or any credential.
 *   - The prompt is short and passed as an argument (no stdin piping, no shell). No permission
 *     bypass flag is ever used.
 *   - The reply is saved to docs/reports/ux-reviews/ for triage; this script changes nothing else.
 * `--dry-run` validates the bundle and prints the command without contacting Antigravity.
 */
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { arg } from "../../pipeline/arg";
import { APPROVED_BRIEF, bundleFiles, bundleFolder, type BundleManifest } from "./bundle";

const id = arg("--id");
const model = arg("--model") ?? "gemini-3.8-flash-high";
if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) {
  console.error("usage: run.ts --id <bundle id> [--dry-run] [--model <id>]");
  process.exit(2);
}
process.chdir(resolve(import.meta.dirname, "../.."));
const bundle = bundleFolder(id);

const MAX_PNG = 6 * 1024 * 1024;
const MAX_TOTAL = 48 * 1024 * 1024;
const MAX_BRIEF = 12 * 1024;
const FORBIDDEN_IN_BRIEF = [
  /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, // email
  /\bresearch\/(orgs|sources)\b/i,
  /research-cache/i,
  /(api[_-]?key|secret|token|passw(or)?d)\s*[:=]/i,
  /\bsk-[A-Za-z0-9]{16,}/,
  /\bBN\s*\d{9}/i,
];

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
const fail: (msg: string) => never = (msg) => stop(`Bundle refused: ${msg}`);

function validate(): BundleManifest {
  if (!existsSync(join(bundle, "manifest.json"))) fail("manifest.json is missing (run capture.ts)");
  const manifest: BundleManifest = JSON.parse(readFileSync(join(bundle, "manifest.json"), "utf8"));
  if (manifest.dataMode !== "demo-fictional")
    fail(`dataMode is "${manifest.dataMode}", not demo-fictional`);
  const listed = new Set(manifest.files.map((f) => f.file));
  const actual = new Map(bundleFiles(bundle).map((f) => [f.file, f.sha256]));
  for (const f of actual.keys()) if (!listed.has(f)) fail(`unlisted file in bundle: ${f}`);
  for (const f of listed) if (!actual.has(f)) fail(`listed file missing: ${f}`);
  const extra = readdirSync(bundle).filter(
    (n) => !["manifest.json", "brief.md", "screenshots", "agy-result.json"].includes(n),
  );
  if (extra.length) fail(`unexpected entries in bundle folder: ${extra.join(", ")}`);
  let total = 0;
  for (const { file, sha256 } of manifest.files) {
    if (actual.get(file) !== sha256) fail(`hash mismatch (file changed after capture): ${file}`);
    const { size } = statSync(join(bundle, file));
    total += size;
    if (file === "brief.md") continue;
    if (!file.endsWith(".png")) fail(`only PNG screenshots are allowed: ${file}`);
    if (size > MAX_PNG) fail(`screenshot too large: ${file}`);
  }
  if (total > MAX_TOTAL) fail("bundle too large");
  const brief = readFileSync(join(bundle, "brief.md"), "utf8");
  if (brief.length > MAX_BRIEF) fail("brief.md too long");
  if (brief !== readFileSync(APPROVED_BRIEF, "utf8"))
    fail("brief.md differs from the approved docs/ux-review/brief.md (re-run capture.ts)");
  for (const rx of FORBIDDEN_IN_BRIEF)
    if (rx.test(brief)) fail(`brief.md matches a forbidden pattern: ${rx}`);
  return manifest;
}

const { files } = validate();
console.log(`Bundle OK: ${files.length} files, demo-fictional data only.`);

const work = mkdtempSync(join(tmpdir(), `candef-ux-${id}-`));
for (const name of ["screenshots", "brief.md"])
  cpSync(join(bundle, name), join(work, name), { recursive: true });

const shots = files.map((f) => f.file).filter((f) => f !== "brief.md");
const prompt =
  "Follow the instructions in ./brief.md exactly. Open and look at each of these image files directly by path (do not list directories and do not start subagents): " +
  shots.join(", ") +
  ". When you have viewed all of them, reply with the review in the Markdown format the brief specifies, in this single reply. You cannot run commands or edit files; do not try.";
const mode = "--effort high --mode plan --sandbox --output-format json --print-timeout 900s";
const args = ["-p", prompt, "--model", model, ...mode.split(" ")];

if (process.argv.includes("--dry-run")) {
  console.log(
    `Dry run. Would run in ${work}:\n  agy ${args.map((a) => JSON.stringify(a)).join(" ")}`,
  );
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
}

console.log(`Running agy (${model}) in ${work} ...`);
const r = spawnSync("agy", args, {
  cwd: work,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
  timeout: 1_000_000,
  maxBuffer: 64 * 1024 * 1024,
});
rmSync(work, { recursive: true, force: true });
writeFileSync(join(bundle, "agy-result.json"), r.stdout ?? "");
if (r.status !== 0) stop(`agy exited with ${r.status}\n${(r.stderr ?? "").slice(0, 2000)}`);
let result: { status?: string; response?: string; usage?: unknown; duration_seconds?: number };
try {
  result = JSON.parse(r.stdout);
} catch {
  stop("agy returned non-JSON output; raw output saved in the bundle folder");
}
if (result.status !== "SUCCESS" || !result.response)
  stop(`agy status: ${result.status}; no review text. Raw output saved in the bundle folder.`);

const dir = resolve("docs", "reports", "ux-reviews");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${id}-${model}.md`);
const header = `# Independent UX review: ${id}

- **Reviewer:** Google Antigravity \`agy\`, model \`${model}\`, plan (read-only) mode, sandboxed.
- **Inputs:** ${files.length} files, fictional demo data only (bundle manifest SHA-256 of file list: ${hash("sha256", JSON.stringify(files)).slice(0, 16)}). See \`docs/ux-review/brief.md\`.
- **Run:** ${new Date().toISOString()}, ${result.duration_seconds?.toFixed(1)} s, usage ${JSON.stringify(result.usage)}.
- **Status:** raw model output below, unedited. Triage and decisions are in the "Triage" section appended by Claude after review. Nothing here has been applied automatically.

---

`;
writeFileSync(file, header + result.response + "\n");
console.log(`Saved ${file}`);
