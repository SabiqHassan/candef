/**
 * candef: research workflow CLI (M3-B). Usage: npm run candef -- <command> …
 *
 *   new <kind> <name> [--slug s] [--by who]        mint an organization (refuses duplicates)
 *   source add <url> --kind k --tier T2 --publisher p --title t [--published YYYY-MM]
 *   capture <sourceId>                             polite, permitted capture into research-cache/
 *   capture <sourceId> --file <path> --method browser|manual [--text <path>] [--retrieved ISO]
 *                                                  register a file saved inside research-cache/ as a capture
 *   fingerprint <sourceId>                         hashes only, no bytes kept (terms silent or no copy allowed)
 *   ledger <slug> <topic> <outcome> --searched "a;b" [--next YYYY-MM] [--at YYYY-MM-DD] [--by who]
 *   validate                                       load + gates + compile; nothing is published
 *   coverage                                       claim-level citation coverage of all of research/ (exit 1 on any gap)
 *   status                                         pilot progress per company (eligibility, topics, proposed, published)
 *   report [--out file]                            semantic review report (HTML, research-cache/)
 *   review <id…> | review --org <slug>             OWNER ONLY: interactive terminal + typed confirmation
 *   workspace [--out file] [--shortlist file]      owner review workspace (HTML, research-cache/review/; read-only)
 *   check --cohort batch11|radar | --companies a,b  check proposed records: review page + result in research-cache/check/; read-only (docs/VERIFICATION.md)
 *   apply-decisions <file>                         OWNER ONLY: apply decisions exported from either page (docs/REVIEW_WORKSPACE.md)
 *   gov-index [--out dir]                          importer index (entities.json, bodies.json) from research/
 *   gov-accept <proposed-agreements.json> <id…>    copy selected import proposals into research/ (still proposed)
 *   retract <id…> --reason "…"                     OWNER ONLY: takedown/correction, logged in research/takedowns.yaml
 *   backup --to <folder> [--encrypt] [--exclude prefix]  verified private backup; exclusions repeatable (D-15)
 *   backup-verify --from <folder>                  check stored hashes; decrypt too when passphrase is set
 *   restore --from <folder> --to <dir>             verified restore into an empty or missing directory
 *   check-links [sourceId…]                        update availability (robots-aware, polite, no content stored)
 *
 * Common options: --dir <research dir> (default research), --cache <dir> (default research-cache).
 * Authorship: --by, or the CANDEF_AUTHOR environment variable.
 * Encryption: CANDEF_BACKUP_PASSPHRASE only (at least 16 characters); never a CLI option.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { ZodError } from "zod";
import { compile } from "../compile/compile";
import {
  addSource,
  appendLedger,
  AuthoringError,
  loadValid,
  localDate,
  newOrg,
} from "../research/authoring";
import { backupCache, restoreCache, verifyBackup } from "../research/backup";
import { captureSource, fingerprintSource, registerLocalCapture } from "../research/capture";
import { CHECK_LABEL } from "../research/check/check";
import { confirmBatch, runCheck, scopeFrom, storedCheck } from "../research/check/run";
import { citationCoverage, formatCoverage } from "../research/coverage";
import {
  applyDecisions,
  auditProblem,
  planDecisions,
  readDecisionsFile,
} from "../research/decisions";
import { researchGates } from "../research/gates";
import { acceptGovProposals, buildGovIndex } from "../research/govImport";
import { checkLinks } from "../research/links";
import { loadResearchCorpus, loadResearchCorpusUncached } from "../research/load";
import { proposedRecordCount } from "../research/records";
import { buildReviewReport } from "../research/report";
import { approvableIds, reviewRecords } from "../research/review";
import { pilotStatus } from "../research/status";
import { retractRecords } from "../research/takedown";
import { buildWorkspace, type WorkspaceShortlist } from "../research/workspace";

const argv = process.argv.slice(2);
/** Flags that take no value. */
const SWITCHES = ["--skip-gov-rows", "--encrypt"];
const flags = new Map<string, string>();
/** Flags without the value they need: the next one is never taken for it. */
const valueless: string[] = [];
const positional: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (!a.startsWith("--")) {
    positional.push(a);
    continue;
  }
  const value = argv[i + 1]?.startsWith("--") ? undefined : argv[i + 1];
  if (value !== undefined && !SWITCHES.includes(a)) i++;
  else if (!SWITCHES.includes(a)) valueless.push(a);
  flags.set(a.slice(2), value ?? "");
}
const flag = (name: string) => flags.get(name);
const dir = resolve(flag("dir") ?? "research");
const cache = resolve(flag("cache") ?? "research-cache");
const today = localDate();

const usage = (text: string) => new AuthoringError(`usage: ${text}`);
const author = () => {
  const by = flag("by") ?? process.env.CANDEF_AUTHOR;
  if (!by) throw new AuthoringError("say who is writing: --by <name> or CANDEF_AUTHOR");
  return by;
};
const need = (name: string) => {
  const v = flag(name);
  if (!v) throw new AuthoringError(`--${name} is required`);
  return v;
};

const save = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
/** `--out`, or a dated file in the cache. */
const outPath = (...fallback: string[]) => resolve(flag("out") ?? join(cache, ...fallback));

/** The research corpus, or null after printing what is wrong with it. */
function loadOrExplain() {
  const { corpus, issues, files } = loadResearchCorpus(dir);
  for (const i of issues) console.error(`${i.file}:${i.path}: ${i.message}`);
  return corpus && { corpus, files };
}

// ---- Owner only ---------------------------------------------------------------------------------

/** Commands that decide what the public sees, with the reason given when they refuse. */
const OWNER_ONLY: Record<string, string> = {
  review: " Agents never approve records.",
  "apply-decisions": " Agents never approve or reject records.",
  retract: "",
};

type Ask = (question: string) => Promise<string>;

/** The owner signs with their name, then types the exact word. Null when they did not. */
async function sign(
  word: string,
  request: (name: string, ask: Ask) => string | Promise<string>,
  nameQuestion = "Your reviewer name (as you sign approvals): ",
): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask: Ask = async (question) => (await rl.question(question)).trim();
  const name = await ask(nameQuestion);
  const typed = await ask(`${await request(name, ask)} Type "${word}": `);
  rl.close();
  return typed === word ? name : null;
}

// ---- Backups ------------------------------------------------------------------------------------

/** Stricter than the other commands' flags: unknown options stop, and `--exclude` can repeat. */
function backupOptions(allowed: string[], switches: string[] = []) {
  const given = new Map<string, string[]>();
  for (let i = 1; i < argv.length; i++) {
    const option = argv[i]!;
    const values = given.get(option) ?? [];
    given.set(option, values);
    if (switches.includes(option)) continue;
    if (!allowed.includes(option))
      throw new AuthoringError("unsupported backup/restore option; see pipeline/cli/candef.ts");
    const value = argv[++i];
    if (!value || value.startsWith("--")) throw new AuthoringError(`${option} requires a value`);
    values.push(value);
  }
  return {
    given,
    required: (option: string) => {
      const value = given.get(option)?.at(-1);
      if (!value) throw new AuthoringError(`${option} is required`);
      return value;
    },
  };
}

// ---- Commands: each prints its result and returns an exit code (nothing = 0) ----------------------

const COMMANDS: Record<string, (...rest: string[]) => Promise<number | void> | number | void> = {
  new(kind, name) {
    if (!kind || !name) throw usage("new <kind> <name>");
    const r = newOrg(dir, { kind, name, slug: flag("slug"), by: author() });
    console.log(`created ${r.id} → ${r.file}`);
  },

  source(verb, url) {
    if (verb !== "add" || !url) throw usage("source add <url> …");
    const r = addSource(dir, {
      url,
      kind: need("kind"),
      tier: need("tier"),
      publisher: need("publisher"),
      title: need("title"),
      publishedOn: flag("published") ?? null,
    });
    console.log(
      `created ${r.id} → ${r.file}\npermissions are "unknown" (= denied) until you record them from the site's terms`,
    );
  },

  async capture(sourceId) {
    if (!sourceId) throw usage("capture <sourceId> [--file <path> --method m]");
    const file = flag("file");
    const method = flag("method");
    if (file && method !== "browser" && method !== "manual")
      throw new AuthoringError("--method browser|manual is required with --file");
    const c = file
      ? await registerLocalCapture(dir, sourceId, file, {
          cacheDir: cache,
          method: method as "browser" | "manual",
          textFile: flag("text"),
          retrievedAt: flag("retrieved"),
        })
      : await captureSource(dir, sourceId, { cacheDir: cache });
    console.log(
      `captured ${c.id}: HTTP ${c.httpStatus}, ${c.path} (sha256 ${c.rawSha256.slice(0, 12)}…)`,
    );
  },

  async fingerprint(sourceId) {
    if (!sourceId) throw usage("fingerprint <sourceId>");
    const f = await fingerprintSource(dir, sourceId);
    console.log(
      `fingerprinted ${f.id}: HTTP ${f.httpStatus} (text sha256 ${f.textSha256?.slice(0, 12) ?? "n/a"}…); no bytes kept`,
    );
  },

  ledger(slug, topic, outcome) {
    if (!slug || !topic || !outcome) throw usage("ledger <slug> <topic> <outcome>");
    const searched = need("searched").split(";");
    appendLedger(dir, slug, {
      topic,
      outcome,
      sourcesSearched: searched.map((s) => s.trim()).filter(Boolean),
      by: author(),
      at: flag("at"),
      nextReview: flag("next") ?? null,
    });
    console.log(`ledger entry added to orgs/${slug}.yaml`);
  },

  async validate() {
    const loaded = loadOrExplain();
    if (!loaded) return 1;
    const { corpus, files } = loaded;
    const { failures, quality, snapshot } = compile(corpus, { today });
    const gates = [...researchGates(corpus, dir), ...failures];
    for (const f of gates) console.error(`GATE [${f.gate}] ${f.message}: ${f.ids.join(", ")}`);
    for (const q of quality) console.warn(`quality [${q.check}] ${q.message}: ${q.ids.join(", ")}`);
    // CI runs `prettier --check .`; report the same here so it is caught before a commit.
    // Loaded here only: Prettier is slow to import and no other command needs it.
    const { unformattedFiles } = await import("../research/format");
    const unformatted = await unformattedFiles(dir);
    for (const f of unformatted)
      console.error(
        `FORMAT ${f}: not Prettier-formatted (run: npx prettier --write ${relative(process.cwd(), dir) || "."})`,
      );
    const cites = citationCoverage(corpus);
    for (const p of cites.problems.slice(0, 20))
      console.error(`CITATION [${p.kind}] ${p.claim}: ${p.problem}`);
    console.log(
      `${files} files · ${corpus.organizations.length} organizations · ${proposedRecordCount(corpus)} proposed records · ${snapshot?.coverage.inUniverse ?? 0} companies would be published · ${cites.cited}/${cites.total} claims cited`,
    );
    return gates.length || unformatted.length || cites.problems.length ? 1 : 0;
  },

  coverage() {
    const loaded = loadOrExplain();
    if (!loaded) return 1;
    const cites = citationCoverage(loaded.corpus);
    console.log(formatCoverage(cites));
    return cites.problems.length ? 1 : 0;
  },

  status() {
    const { corpus } = loadValid(dir);
    console.log(pilotStatus(corpus, today) ?? "no companies in research/ yet");
  },

  report() {
    const out = outPath("reports", `review-${today}.html`);
    save(out, buildReviewReport(dir, { today, cacheDir: cache }));
    console.log(`review report → ${out}`);
  },

  workspace() {
    const out = outPath("review", `workspace-${today}.html`);
    const listFile = flag("shortlist");
    const shortlist: WorkspaceShortlist | undefined = listFile
      ? JSON.parse(readFileSync(resolve(listFile), "utf8"))
      : undefined;
    save(out, buildWorkspace(dir, { today, cacheDir: cache, shortlist }));
    console.log(`review workspace → ${out}`);
    console.log(
      "Open it in a browser, export decisions, then run apply-decisions in your own terminal.",
    );
  },

  /** Read-only on research/: agents may run it. */
  async check() {
    const scope = scopeFrom(flag("cohort"), flag("companies"));
    const { corpus } = loadValid(dir);
    console.log(`Checking ${scope.name} (reading the federal datasets can take minutes)…`);
    const file = await runCheck(corpus, { cacheDir: cache, today, scope });
    const base = join(cache, "check", `${scope.name}-${today}`);
    save(`${base}.json`, JSON.stringify(file, null, 2));
    save(`${base}.html`, buildWorkspace(dir, { today, cacheDir: cache, check: file }));
    const { passes, needs_you, fix_first } = file.counts;
    console.log(
      `${passes} pass, ${needs_you} need the owner, ${fix_first} to fix first; audit of ${file.audit.length}`,
    );
    const open = file.records.filter((r) => r.result === "fix_first");
    for (const [check, label] of Object.entries(CHECK_LABEL)) {
      const n = open.filter((r) =>
        r.checks.some((c) => c.check === check && /^(fix_first|unanswered)$/.test(c.result)),
      ).length;
      if (n) console.log(`  fix first, ${label}: ${n}`);
    }
    for (const p of file.answerProblems) console.log(`  outside answer not counted: ${p}`);
    if (file.missing.length)
      console.log(`  ${file.missing.length} missing event(s) reported by outside checkers (leads)`);
    console.log(
      `result → ${base}.json\nreview page → ${base}.html (batch ${file.batch.slice(0, 12)})`,
    );
  },

  async "apply-decisions"(path) {
    if (!path) throw usage("apply-decisions <decisions file>");
    const file = readDecisionsFile(resolve(path));
    let checked: Awaited<ReturnType<typeof confirmBatch>> | undefined;
    if (file.version === 2) {
      console.log("Running the check again (reading the federal datasets can take minutes)…");
      const { corpus } = loadValid(dir, loadResearchCorpusUncached);
      checked = await confirmBatch(corpus, storedCheck(cache, file.tiers.batch), cache);
      const problem = auditProblem(file, checked);
      if (problem) console.log(`Records that passed are NOT applied: ${problem}.`);
    }
    const { corpus } = loadValid(dir);
    const planFor = (includeUnopened: boolean) =>
      planDecisions(corpus, file, today, { checked, includeUnopened });
    const plan = planFor(false);
    const list = (label: string, ds: { id: string }[]) =>
      ds.length && console.log(`  ${label}: ${ds.length} (${ds.map((d) => d.id).join(", ")})`);
    console.log(
      `Decisions exported ${file.exportedAt} from workspace ${file.workspace.generatedAt}:`,
    );
    console.log(`  approve: ${plan.approve.length}`);
    console.log(`  reject: ${plan.reject.length}`);
    list("approve, but no source was opened in the workspace", plan.unopened);
    list("SKIPPED, record changed since the workspace was made (decide again)", plan.stale);
    list(
      "SKIPPED, approval refused (fails its evidence rule or has to be fixed first)",
      plan.refused,
    );
    list("SKIPPED, the audit does not vouch for the batch", plan.held);
    list("SKIPPED unless the name or identity anchor it rests on is approved too", plan.waiting);
    list("SKIPPED, no longer proposed", plan.notProposed);
    list("SKIPPED, unknown record", plan.unknown);
    let includeUnopened = false;
    const reviewer = await sign("apply", async (name, ask) => {
      if (plan.unopened.length)
        includeUnopened =
          (await ask(
            `${plan.unopened.length} approval(s) were marked without opening a source. Type "checked" if you verified them another way; anything else leaves them proposed: `,
          )) === "checked";
      const { approve, unopened, reject } = planFor(includeUnopened);
      const count = approve.length + (includeUnopened ? unopened.length : 0) + reject.length;
      return `Apply ${count} decision(s) as "${name}"? This writes review blocks into research/.`;
    });
    if (reviewer === null) {
      console.log("nothing applied");
      return 1;
    }
    const by = { reviewer, at: today, includeUnopened, checked };
    const { approved, rejected } = applyDecisions(dir, file, by);
    console.log(`approved ${approved.length} record(s); rejected ${rejected.length}.`);
    console.log("Commit the changed research files yourself, as your own commit.");
  },

  async review(...given) {
    let ids = given;
    const slug = flag("org");
    if (slug) {
      const { corpus } = loadValid(dir);
      const org = corpus.organizations.find((o) => o.slug === slug);
      if (!org) throw new AuthoringError(`no organization with slug ${slug}`);
      ids = approvableIds(corpus, org.id, today);
      console.log(`${org.name}: ${ids.length} approvable record(s): ${ids.join(", ")}`);
    }
    if (!ids.length) throw usage("review <id…> | review --org <slug>");
    const reviewer = await sign(
      "approve",
      (name) =>
        `Approve ${ids.length} record(s) as "${name}" after checking each against its source?`,
    );
    if (reviewer === null) {
      console.log("nothing approved");
      return 1;
    }
    const { reviewed } = reviewRecords(dir, { ids, reviewer, at: today });
    console.log(`approved ${reviewed.length} record(s): ${reviewed.join(", ")}`);
  },

  async retract(...ids) {
    if (!ids.length) throw usage('retract <id…> --reason "…"');
    const reason = need("reason");
    const by = await sign(
      "retract",
      () => `Retract ${ids.length} record(s) and log the takedown?`,
      "Your name (as you sign approvals): ",
    );
    if (by === null) {
      console.log("nothing retracted");
      return 1;
    }
    const { retracted } = retractRecords(dir, { ids, by, at: today, reason });
    console.log(
      `retracted ${retracted.length}; logged in research/takedowns.yaml. Rebuild and publish to take effect.`,
    );
  },

  async backup() {
    const { given, required } = backupOptions(["--to", "--cache", "--exclude"], ["--encrypt"]);
    const r = await backupCache(
      resolve(given.get("--cache")?.at(-1) ?? "research-cache"),
      required("--to"),
      process.cwd(),
      { encrypt: given.has("--encrypt"), exclude: given.get("--exclude") },
    );
    console.log(
      `${r.files} files: ${r.copied} copied (verified), ${r.unchanged} unchanged, ${r.excluded} excluded${r.previous.length ? `, previous encrypted files kept: ${r.previous.join(", ")}` : ""}${r.conflicts.length ? `, ${r.conflicts.length} CONFLICTS kept side by side: ${r.conflicts.join(", ")}` : ""}`,
    );
    return r.conflicts.length ? 1 : 0;
  },

  async "backup-verify"() {
    const r = await verifyBackup(backupOptions(["--from"]).required("--from"));
    console.log(JSON.stringify(r));
    return r.ok ? 0 : 1;
  },

  async restore() {
    const { required } = backupOptions(["--from", "--to"]);
    const r = await restoreCache(required("--from"), required("--to"), process.cwd());
    console.log(JSON.stringify(r));
    return r.failed.length ? 1 : 0;
  },

  async "check-links"(...ids) {
    const results = await checkLinks(dir, { ids: ids.length ? ids : undefined });
    for (const r of results) console.log(`${r.availability.padEnd(11)} ${r.sourceId} ${r.detail}`);
  },

  "gov-index"() {
    const out = outPath("imports", `index-${today}`);
    const { entities, bodies } = buildGovIndex(loadValid(dir).corpus);
    save(join(out, "entities.json"), JSON.stringify(entities, null, 2));
    save(join(out, "bodies.json"), JSON.stringify(bodies, null, 2));
    console.log(
      `${entities.length} companies, ${Object.keys(bodies).length} department keys → ${out}`,
    );
  },

  "gov-accept"(file, ...ids) {
    if (!file || !ids.length) throw usage("gov-accept <proposed-agreements.json> <id…>");
    const { accepted } = acceptGovProposals(dir, resolve(file), ids);
    console.log(`added ${accepted.length} proposed agreement(s); they await owner review`);
  },
};

async function main(): Promise<number> {
  const [cmd = "", ...rest] = positional;
  if (!Object.hasOwn(COMMANDS, cmd)) {
    console.log(
      "commands: new, source add, capture, fingerprint, ledger, validate, status, report, workspace, check, review (owner only), apply-decisions (owner only), gov-index, gov-accept, check-links, backup, retract (owner only). See pipeline/cli/candef.ts.",
    );
    return cmd ? 1 : 0;
  }
  // An agent's shell has no interactive terminal, so this refuses before reading anything.
  if (Object.hasOwn(OWNER_ONLY, cmd) && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.error(
      `candef ${cmd} is owner-only and needs an interactive terminal.${OWNER_ONLY[cmd]}`,
    );
    return 2;
  }
  if (valueless.length) throw new AuthoringError(`${valueless[0]} requires a value`);
  return (await COMMANDS[cmd]!(...rest)) ?? 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    if (e instanceof ZodError)
      for (const i of e.issues)
        console.error(`candef: ${i.path.join(".") || "input"}: ${i.message}`);
    else console.error(e instanceof AuthoringError ? `candef: ${e.message}` : e);
    process.exit(1);
  },
);
