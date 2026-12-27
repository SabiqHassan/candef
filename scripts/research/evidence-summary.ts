/**
 * Plain-language evidence summaries for the owner's review (P-37, P-38).
 *
 * Reads the proposed research corpus and prints, per company, what the records say and what they
 * rest on: the eligibility decision and rationale as written in the record, headquarters, how many
 * government agreements by funder and program, financing rounds, and the research ledger. It
 * states only what the records contain (no new facts, no source excerpts) and never approves or
 * changes anything.
 *
 *   npx tsx scripts/research/evidence-summary.ts <slug> [<slug>…] > out.md
 *   npx tsx scripts/research/evidence-summary.ts --weak > docs/research/weak-inclusions.md
 */
import { resolve } from "node:path";
import { loadResearchCorpus } from "../../pipeline/research/load";
import type { Agreement, Organization } from "../../src/domain/schema/corpus";

const { corpus, issues } = loadResearchCorpus(resolve("research"));
if (!corpus) {
  console.error(issues.map((i) => `${i.file}: ${i.message}`).join("\n"));
  process.exit(1);
}
const WEAK = [
  "sarcomere-dynamics",
  "sanctuary-cognitive-systems",
  "anyon-systems",
  "solace-power",
  "rutter",
  "wolf-advanced-technology-canada",
  "octasic",
  "spacebridge",
];

const cad = new Intl.NumberFormat("en-CA", {
  style: "currency",
  currency: "CAD",
  maximumFractionDigits: 0,
});

const FAMILY: Record<Agreement["family"], string> = {
  procurement: "procurement contract",
  grant_contribution: "grant or contribution",
  other_transfer: "other transfer payment (neither grant nor purchase)",
  partnership: "partnership",
};

const nameOf = (id: string) => corpus.organizations.find((o) => o.id === id)?.name ?? id;
const payers = (a: Agreement) =>
  a.parties.filter((p) => p.role === "buyer" || p.role === "funder").map((p) => nameOf(p.orgId));

const agreementsTable = (org: Organization, agreements: Agreement[]): string[] => {
  if (!agreements.length) return ["None recorded."];
  const groups = new Map<string, Agreement[]>();
  for (const a of agreements) {
    const program =
      corpus.programs.find((p) => p.id === a.programId)?.name ??
      a.externalIds.find((x) => x.system === "tbs-grants:program")?.value ??
      "no program recorded";
    const key = `${payers(a)[0] ?? "unknown funder"} | ${FAMILY[a.family]} | ${program}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const rows = [...groups].sort().map(([key, list]) => {
    const values = list.flatMap(
      (a) => a.disclosureRows.at(-1)?.totalValue ?? a.valueStatements[0]?.money.amount ?? [],
    );
    const total = values.reduce((sum, v) => sum + Number(v), 0);
    const inCad = list.every((a) => a.currency === "CAD");
    const amount = inCad ? cad.format(total) : `${total} (mixed currencies)`;
    const named = list.filter((a) =>
      a.parties.some((p) => p.orgId === org.id && p.evidenceStrength === "named_in_description"),
    ).length;
    // Only the first three " | " parts are columns.
    const columns = key.split(" | ").slice(0, 3).join(" | ");
    return `| ${columns} | ${list.length} | ${values.length ? amount : "not stated"} | ${named ? `${named} by description only` : "party of record"} |`;
  });
  return [
    "| Funder | Kind | Program | Count | Value (CAD, as disclosed) | Named as recipient |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ];
};

const summarize = (org: Organization): string[] => {
  const facts = corpus.assertions.filter((a) => a.subjectId === org.id);
  const fact = (p: string) => facts.find((a) => a.predicate === p)?.value;
  const eligibility = fact("eligibility") as { decision?: string; rationale?: string } | undefined;
  const hq = fact("hq_location") as
    { city?: string | null; province?: string; country?: string } | undefined;
  const place = hq && [hq.city, hq.province, hq.country].filter(Boolean).join(", ");
  const rationale = eligibility?.rationale?.replace(/\s+/g, " ").trim();

  const agreements = corpus.agreements.filter((a) => a.parties.some((p) => p.orgId === org.id));
  const withDefence = agreements.filter((a) => payers(a).includes("National Defence")).length;
  const rounds = corpus.rounds.filter((r) => r.companyId === org.id);
  const ledger = corpus.research
    .filter((r) => r.subjectId === org.id)
    .map(
      (l) => `- ${l.topic}: ${l.outcome} (${l.at}; ${l.sourcesSearched.length} sources searched)`,
    );
  const sources = new Set(facts.flatMap((a) => a.evidence.map((e) => e.sourceId)));
  return [
    `## ${org.name}`,
    "",
    `- **Legal name on record:** ${(fact("legal_name") as string | undefined) ?? "not recorded"}`,
    `- **Headquarters on record:** ${place ?? "not recorded"}`,
    `- **Eligibility (analyst interpretation, proposed):** ${eligibility?.decision ?? "not recorded"}`,
    ...(rationale ? ["", `> ${rationale}`] : []),
    "",
    `### Government agreements (${agreements.length})`,
    "",
    ...agreementsTable(org, agreements),
    "",
    `Agreement records with National Defence as buyer or funder: **${withDefence}**. If the rationale above cites defence-program rows (IDEaS, RDII, SADI) that are not in this table, those rows are evidence for the eligibility judgement only and are not yet agreement records.`,
    "",
    `### Financing rounds recorded: ${rounds.length}`,
    "",
    ...rounds.map((r) => `- ${r.label ?? r.stage ?? "Round"}, ${r.date ?? "date not stated"}`),
    "",
    "### Research ledger",
    "",
    ...(ledger.length ? ledger : ["No entries."]),
    "",
    `Distinct sources cited by the company's own facts: ${sources.size}.`,
    "",
  ];
};

const args = process.argv.slice(2);
const slugs = args.includes("--weak") ? WEAK : args.filter((a) => !a.startsWith("--"));
const summaries = slugs.flatMap((slug) => {
  const org = corpus.organizations.find((o) => o.slug === slug);
  return org ? summarize(org) : [`## ${slug}`, "", "No record with this slug.", ""];
});
console.log(
  [
    "# Evidence summaries for the owner's review",
    "",
    "Generated by `scripts/research/evidence-summary.ts` from the proposed corpus. It restates what the records contain; it adds no facts and approves nothing. Every number below is traceable in the company's file under `research/orgs/`; open the sources in the review report (`candef report`).",
    "",
    "**Data caveat (found while generating this):** the program column is the name TBS published with each grant (the importer keeps it on the record). Department coverage was completed on 2026-10-14 (CED, ACOA and eight others added), so RDII rows now appear as agreements.",
    "",
    "**Reading the table:** defence-program funding (IDEaS, RDII, SADI) shows the company took part in a program run by or for government. It is not a procurement contract or a customer relationship (P-38).",
    "",
    ...summaries,
  ].join("\n"),
);
