import { mkdir, readFile, readdir, lstat, realpath, writeFile, unlink } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import { z } from "zod";
import { append } from "../../../src/domain/collections";
import { Agreement, type Corpus } from "../../../src/domain/schema/corpus";
import { canonicalJson } from "../../compile/hash";
import { loadResearchCorpus } from "../../research/load";
import { assertOutputPath } from "./cli";
import { AgreementIdentity } from "./identity";
import { compare, digest } from "./locators";
import { ALIAS_FILE, planMigration, readAliases, resolveAlias } from "./migration";
import { ignoreMissing, writeReviewOutputs } from "./output";

const Metadata = z.object({
  version: z.literal(1),
  identities: z.array(AgreementIdentity),
  decisions: z.array(z.looseObject({ outcome: z.string() })),
  warnings: z.array(z.unknown()).default([]),
});
async function researchFiles(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const entries = (await readdir(root, { withFileTypes: true, recursive: true }))
    .map((entry) => ({ entry, path: join(entry.parentPath, entry.name) }))
    .sort((a, b) => compare(a.path, b.path));
  for (const { entry, path } of entries) {
    const name = relative(root, path).replaceAll("\\", "/");
    if (entry.isSymbolicLink()) throw new Error(`Refusing linked input: ${name}`);
    if (entry.isDirectory() || !(/\.ya?ml$/i.test(name) || name === ALIAS_FILE)) continue;
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink > 1)
      throw new Error(`Refusing nonregular or hard-linked input: ${name}`);
    files.set(name, await readFile(path, "utf8"));
  }
  return files;
}
export async function createMigrationBundle(researchPath: string, importPath: string) {
  const research = await realpath(researchPath);
  const imported = await realpath(importPath);
  const originals = await researchFiles(research);
  const loaded = loadResearchCorpus(research);
  if (!loaded.corpus)
    throw new Error(
      `Invalid research corpus: ${loaded.issues.map((i) => `${i.file}:${i.path} ${i.message}`).join("; ")}`,
    );
  const incomingText = await readFile(join(imported, "all-agreements.json"), "utf8");
  const metadataText = await readFile(join(imported, "linkage.json"), "utf8");
  const incoming = z.array(Agreement).parse(JSON.parse(incomingText));
  const metadata = Metadata.parse(JSON.parse(metadataText));
  const payload = {
    version: 1 as const,
    research,
    imported,
    inputs: Object.fromEntries([...originals].map(([name, content]) => [name, digest(content)])),
    importHashes: { agreements: digest(incomingText), linkage: digest(metadataText) },
    plan: planMigration(
      loaded.corpus.agreements,
      incoming,
      metadata.identities,
      readAliases(research),
    ),
    newLinks: metadata.decisions.filter((d) => d.outcome === "linked"),
    candidates: metadata.decisions.filter((d) => d.outcome === "candidate"),
    warnings: metadata.warnings,
  };
  return { ...payload, hash: digest(payload) };
}
export type MigrationBundle = Awaited<ReturnType<typeof createMigrationBundle>>;

const reviewable = (corpus: Corpus) =>
  Object.entries({
    assertion: corpus.assertions,
    round: corpus.rounds,
    agreement: corpus.agreements,
    acquisition: corpus.acquisitions,
  }).flatMap(([kind, records]) => records.map((r) => ({ key: `${kind}:${r.id}`, record: r })));
/**
 * Records the owner has reviewed (or that are no longer plain proposals), keyed by kind and id, with
 * their canonical content. A migration may share a file with them but must leave each one exactly
 * as it was (BACKLOG item 7, owner go-ahead 2026-10-16).
 */
export function protectedRecords(corpus: Corpus): Map<string, string> {
  return new Map(
    reviewable(corpus)
      .filter(({ record: r }) => r.review !== null || r.verification !== "proposed")
      .map(({ key, record }) => [key, canonicalJson(record)]),
  );
}
/** Protected records that are missing or different after a write. */
export function changedProtectedRecords(before: Corpus, after: Corpus): string[] {
  const now = new Map(reviewable(after).map(({ key, record }) => [key, record]));
  return [...protectedRecords(before)]
    .filter(([key, content]) => !now.has(key) || canonicalJson(now.get(key)) !== content)
    .map(([key]) => key)
    .sort(compare);
}

/** A file's `defaults` expand into every record in it, so a migration must not change them. */
export function defaultsChanged(original: string, next: string): boolean {
  const defaults = (text: string) =>
    canonicalJson((parseDocument(text).toJS() as { defaults?: unknown } | null)?.defaults);
  return defaults(original) !== defaults(next);
}

/** The file's text with some agreements removed and others added at the end of its list. */
function editAgreements(
  file: string,
  original: string,
  removing: Set<string>,
  adding: Agreement[],
): string {
  const doc = parseDocument(original);
  if (!isMap(doc.contents)) throw new Error(`Invalid mapping: ${file}`);
  const list = doc.get("agreements", true);
  if (list === undefined) throw new Error("Expected agreement sequence");
  if (!isSeq(list)) throw new Error(`Invalid agreement list: ${file}`);
  list.items = list.items.filter((node) => !(isMap(node) && removing.has(String(node.get("id")))));
  for (const a of adding) list.add(doc.createNode(a));
  const text = doc.toString();
  if (defaultsChanged(original, text))
    throw new Error(`Migration would change the defaults block: ${file}`);
  return text;
}

/** Explicit apply only. History is immutable; a stale bundle never authorizes new content. */
export async function applyMigrationBundle(
  bundle: MigrationBundle,
  expectedHash: string,
  outputPath: string,
): Promise<void> {
  const { hash, ...payload } = bundle;
  const { research, imported, plan } = bundle;
  if (hash !== expectedHash || digest(payload) !== hash) throw new Error("Migration hash mismatch");
  const output = await assertOutputPath(outputPath);
  if (!output.split(/[\\/]/).includes("research-cache"))
    throw new Error("Migration output must be inside research-cache/");
  if ((await createMigrationBundle(research, imported)).hash !== hash)
    throw new Error("Stale migration: regenerate the dry run");
  if (plan.changes.some((c) => c.blocked && c.action !== "unchanged" && c.action !== "missing"))
    throw new Error("Migration touches a reviewed or non-proposed record");
  const { corpus, origins } = loadResearchCorpus(research);
  if (!corpus) throw new Error("Invalid research corpus");
  const changes = plan.changes.filter(
    (c) => !c.blocked && !["candidate", "missing", "unchanged"].includes(c.action),
  );
  const removing = new Set(changes.flatMap((c) => c.oldIds));
  const guarded = protectedRecords(corpus);
  for (const id of removing)
    if (guarded.has(`agreement:${id}`))
      throw new Error(`Migration would remove a reviewed or non-proposed record: ${id}`);
  const adding = new Set(changes.flatMap((c) => c.newIds));
  const replacements = plan.replacements.filter((a) => adding.has(a.id));
  const remaining = new Set(
    [...corpus.agreements.filter((a) => !removing.has(a.id)), ...replacements].map((a) => a.id),
  );
  for (const { from } of plan.aliases)
    if (resolveAlias(from, plan.aliases).some((id) => !remaining.has(id)))
      throw new Error(`Dangling alias: ${from}`);

  // Files with reviewed records are allowed; those records are compared after the write below.
  const additions = new Map<string, Agreement[]>();
  for (const id of removing) {
    const origin = origins.get(id);
    if (!origin) throw new Error(`Missing origin: ${id}`);
    additions.set(origin.file, []);
  }
  const sources = new Set(corpus.sources.map((s) => s.id));
  const orgs = new Set(corpus.organizations.map((o) => o.id));
  for (const a of replacements) {
    Agreement.parse(a);
    if (a.review !== null || a.verification !== "proposed")
      throw new Error("Only plain proposals may be applied");
    if (
      a.evidence.some((e) => !sources.has(e.sourceId)) ||
      a.parties.some((p) => !orgs.has(p.orgId))
    )
      throw new Error(`Unregistered source or party: ${a.id}`);
    const recipients = a.parties.filter((p) => p.role === "prime" || p.role === "recipient");
    const origin = recipients.length === 1 && origins.get(recipients[0]!.orgId);
    if (!origin) throw new Error(`No unique recipient file: ${a.id}`);
    append(additions, origin.file, a);
  }
  const originals = await researchFiles(research);
  const writes = new Map<string, string>();
  for (const file of [...additions.keys()].sort(compare))
    writes.set(file, editAgreements(file, originals.get(file)!, removing, additions.get(file)!));
  const aliasText = canonicalJson({ version: 1, aliases: plan.aliases }) + "\n";
  if (originals.get(ALIAS_FILE) !== aliasText) writes.set(ALIAS_FILE, aliasText);
  if (!writes.size) return;

  const replaceFile = (file: string, content: string) =>
    writeReviewOutputs(dirname(join(research, file)), { [basename(file)]: content });
  const lock = join(research, ".gov-linkage.lock");
  await writeFile(lock, hash, { flag: "wx" });
  const applied: string[] = [];
  try {
    if ((await createMigrationBundle(research, imported)).hash !== hash)
      throw new Error("Stale migration after acquiring lock");
    const history = join(output, "history", hash);
    if ((await assertOutputPath(history)).toLowerCase() !== history.toLowerCase())
      throw new Error("Refusing linked history directory");
    await mkdir(dirname(history), { recursive: true });
    await mkdir(history); // Never overwrite an earlier attempt's history.
    const record = async (file: string, content: string) => {
      await mkdir(dirname(join(history, file)), { recursive: true });
      await writeFile(join(history, file), content, { flag: "wx" });
    };
    for (const file of writes.keys())
      if (originals.has(file)) await record(file, originals.get(file)!);
    await record("migration.json", canonicalJson(bundle) + "\n");
    for (const [file, content] of writes) {
      const current = await readFile(join(research, file), "utf8").catch(ignoreMissing);
      if (current !== originals.get(file)) throw new Error(`Concurrent edit: ${file}`);
      await replaceFile(file, content);
      applied.push(file);
    }
    const after = loadResearchCorpus(research);
    if (!after.corpus) throw new Error("Applied corpus did not validate");
    // Approvals are bound to content: any difference in a reviewed record undoes the whole apply.
    const changed = changedProtectedRecords(corpus, after.corpus);
    if (changed.length)
      throw new Error(`Migration would change reviewed records: ${changed.join(", ")}`);
    await record("complete.json", canonicalJson({ hash, files: applied }) + "\n");
  } catch (error) {
    for (const file of applied.reverse()) {
      if ((await readFile(join(research, file), "utf8")) !== writes.get(file))
        throw new Error(`Concurrent edit prevents rollback; restore from history: ${file}`, {
          cause: error,
        });
      const original = originals.get(file);
      if (original === undefined) await unlink(join(research, file));
      else await replaceFile(file, original);
    }
    throw error;
  } finally {
    await unlink(lock);
  }
}

export function renderMigration({ hash, plan, newLinks, candidates }: MigrationBundle): string {
  return [
    "# Government linkage migration — DRY RUN",
    "",
    `Plan hash: ${hash}`,
    "",
    "Apply only after the owner's review. No approval is carried to changed content.",
    "",
    `Reviewed records: ${plan.reviewedIds.join(", ") || "none"}`,
    `Linked rows: ${newLinks.length}; candidates: ${candidates.length}.`,
    "",
    ...plan.changes.map(
      (c) =>
        `- ${c.action}${c.blocked ? " [BLOCKED]" : ""}: ${c.oldIds.join(", ") || "new"} → ${c.newIds.join(", ") || "absent"}; fields: ${c.fields.join(", ") || "none"}. ${c.reason}`,
    ),
    "",
    "Full row decisions, hashes, aliases and unresolved cases are in migration.json.",
    "",
  ].join("\n");
}
