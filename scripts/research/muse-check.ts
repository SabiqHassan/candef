/**
 * Writes the questions of the outside check (docs/VERIFICATION.md): claims from research/ as numbered
 * checks for an AI that is not Claude, in packs that each hold the full instructions, so one file is
 * one chat. Read-only on research/.
 *
 *   npx tsx scripts/research/muse-check.ts --cohort batch11 | --companies slug,slug
 *       the proposed records whose outside check is still open; each ID carries the claim's code, and
 *       `candef check` reads the saved answers
 *   npx tsx scripts/research/muse-check.ts
 *       every claim in research/, for a general look at the site; these answers count for no record
 *   options: [--out <dir>] [--size 40] [--dir research] [--cache research-cache]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { append } from "../../src/domain/collections";
import type { Corpus, Evidence } from "../../src/domain/schema/corpus";
import { localDate } from "../../pipeline/research/authoring";
import { citer, claimCode, claimsOf, type Claim } from "../../pipeline/research/check/claims";
import { runCheck, scopeFrom } from "../../pipeline/research/check/run";
import { loadResearchCorpus } from "../../pipeline/research/load";
import { cache, flag, researchDir } from "./cli";

/** The claims of the scope's records that no outside answer has settled yet, with their codes. */
async function openClaims(corpus: Corpus, scope: ReturnType<typeof scopeFrom>) {
  const { records } = await runCheck(corpus, { cacheDir: cache, today: localDate(), scope });
  const open = new Map(
    records
      .filter((r) => r.checks.some((c) => c.result === "unanswered"))
      .map((r) => [r.id, r.hash]),
  );
  return claimsOf(corpus).flatMap((c) => {
    const hash = open.get(c.recordId);
    return hash ? [{ ...c, code: claimCode(hash, c.text) }] : [];
  });
}

const size = Number(flag("size") ?? 40);
const { corpus, issues } = loadResearchCorpus(researchDir);
if (!corpus) throw new Error(`research corpus invalid: ${issues.length} problem(s)`);
const scoped = flag("cohort") !== undefined || flag("companies") !== undefined;
const scope = scoped ? scopeFrom(flag("cohort"), flag("companies")) : null;
const out = resolve(flag("out") ?? join(cache, "muse-check", scope?.name ?? ""));
const claims: (Claim & { code?: string })[] = scope
  ? await openClaims(corpus, scope)
  : claimsOf(corpus);

// Facts can cite contract rows that are not agreement records; the local dataset copy names their department.
const ownersFile = "research-cache/muse-contract-owners.json";
const cite = citer(
  corpus,
  existsSync(ownersFile)
    ? (JSON.parse(readFileSync(ownersFile, "utf8")) as Record<string, string | undefined>)
    : {},
);
const citation = (e: Evidence) => {
  const { text, url, where } = cite(e);
  return `${text}: ${url || "(no address)"}${where}`;
};

const orgs = new Map(corpus.organizations.map((o) => [o.id, o]));
const nameOf = (id: string) => orgs.get(id)?.name ?? id;
const byOrg = new Map<string, typeof claims>();
for (const claim of claims) append(byOrg, claim.orgId, claim);
const isOther = (id: string) => Number(orgs.get(id)?.kind !== "company");
const companiesFirst = [...byOrg].sort(
  ([a], [b]) => isOther(a) - isOther(b) || nameOf(a).localeCompare(nameOf(b)),
);

// Fill packs with whole organizations; split one only when it is bigger than a pack on its own.
type Pack = {
  count: number;
  parts: { name: string; items: typeof claims; part: number; of: number }[];
};
const packs: Pack[] = [];
for (const [orgId, all] of companiesFirst) {
  const of = Math.ceil(all.length / size);
  const cut = (i: number) => Math.floor((i * all.length) / of);
  for (let part = 1; part <= of; part++) {
    const items = all.slice(cut(part - 1), cut(part));
    let pack = packs.at(-1);
    if (!pack || pack.count + items.length > size) packs.push((pack = { count: 0, parts: [] }));
    pack.parts.push({ name: nameOf(orgId), items, part, of });
    pack.count += items.length;
  }
}

// Packs go on counting after those already written: a new answer never overwrites an earlier one.
const earlier = ["packs", "returns"].flatMap((dir) =>
  scope && existsSync(join(out, dir)) ? readdirSync(join(out, dir)) : [],
);
const before = Math.max(0, ...earlier.map((file) => Number(/^P(\d+)/i.exec(file)?.[1] ?? 0)));

const instructions = readFileSync("docs/verification/muse-check-prompt.md", "utf8").trim();
rmSync(join(out, "packs"), { recursive: true, force: true });
mkdirSync(join(out, "packs"), { recursive: true });
const twoDigits = (n: number) => String(n).padStart(2, "0");
const packName = (n: number) => `P${twoDigits(before + n + 1)}`;
const index = packs.map(({ count, parts }, n) => {
  const pack = packName(n);
  let i = 0;
  const numbered = parts.map((p) => ({
    ...p,
    items: p.items.map((c) => ({
      ...c,
      id: `${pack}-${twoDigits(++i)}${c.code ? `-${c.code}` : ""}`,
    })),
  }));
  const ids = numbered.flatMap((p) => p.items.map((c) => c.id));
  const first = ids[0]!;
  const last = ids.at(-1)!;
  const body = numbered.flatMap(({ name, items, part, of }) => [
    "",
    `### ${name}${of > 1 ? ` (part ${part} of ${of})` : ""}`,
    "",
    ...items.flatMap(({ id, text, evidence }) => [
      `- **${id}** | ${text}`,
      ...[...new Set(evidence.map(citation))].map((c) => `  - source: ${c}`),
    ]),
  ]);
  const text = instructions
    .replaceAll("{{PACK}}-01", first)
    .replaceAll("{{PACK}}", pack)
    .replaceAll("{{COUNT}}", String(count))
    .replaceAll("{{LAST}}", last);
  const copyIds = scope
    ? `\nCopy every ID exactly as printed, with the eight characters at its end. An answer with another ID is thrown away.\n`
    : "";
  writeFileSync(
    join(out, "packs", `${pack}.md`),
    `${text}\n\n## 7. The checks (${count}, from ${first} to ${last})\n${copyIds}${body.join("\n")}\n\nEnd of pack ${pack}. Start with ${first} now.\n`,
  );
  const names = parts.map(({ name, part, of }) => name + (of > 1 ? ` (${part}/${of})` : ""));
  return `| [ ] | ${pack} | ${count} | ${names.join(", ")} |`;
});
const total = packs.reduce((sum, p) => sum + p.count, 0);
const nextStep = scope
  ? ` An answer from another tool than Muse is saved as \`returns/${packName(0)}__gemini.md\`. Then run \`npm run candef -- check\` for the same companies again.`
  : "";
writeFileSync(
  join(out, "INDEX.md"),
  `# Muse fact-check: ${packs.length} packs, ${total} checks\n\nOne file in \`packs/\` is one new chat: paste the whole file as the first message. If the answer stops early, reply \`continue\`. Save each answer as \`returns/${packName(0)}.md\` and so on.${nextStep}\n\n| Done | Pack | Checks | Covers |\n| --- | --- | --- | --- |\n${index.join("\n")}\n`,
);
mkdirSync(join(out, "returns"), { recursive: true });
console.log(`${packs.length} packs, ${total} checks -> ${out}`);
