/**
 * Citation coverage of the whole research corpus (P-36, docs/CITATIONS.md).
 *
 * The compile gate checks published claims; this checks every claim in `research/`, published or
 * not, so gaps show up while records are still proposed. It applies the same rules (a registered
 * source with a URL, title and publisher; a specific locator; related-link evidence never alone)
 * and reports counts per claim kind and the best source tier behind each claim.
 */
import type { Corpus, Evidence, Source } from "../../src/domain/schema/corpus";
import { isSpecificLocator } from "../compile/citations";

export interface CitationCoverage {
  /** Per claim kind: claims, those with usable citations, and the best source tier of each of those. */
  kinds: { kind: string; total: number; cited: number; bestTier: Record<Source["tier"], number> }[];
  problems: { kind: string; claim: string; problem: string }[];
  total: number;
  cited: number;
}

function problemsWith(evidence: Evidence[], sources: Map<string, Source>): string[] {
  if (evidence.length === 0) return ["no citation"];
  const problems: string[] = [];
  for (const { sourceId, locator } of evidence) {
    const s = sources.get(sourceId);
    if (!s) problems.push(`cites unregistered source ${sourceId}`);
    if (s && !s.url.trim()) problems.push(`source ${sourceId} has no URL`);
    if (s && !(s.title.trim() && s.publisher.trim()))
      problems.push(`source ${sourceId} lacks a title or publisher`);
    if (!isSpecificLocator(locator))
      problems.push(`locator "${locator}" in ${sourceId} does not say where the claim is`);
  }
  if (evidence.every((e) => e.locatorQuality === "related_link"))
    problems.push("only related-link evidence");
  return problems;
}

export function citationCoverage(corpus: Corpus): CitationCoverage {
  const sources = new Map(corpus.sources.map((s) => [s.id, s]));
  const kinds = new Map<string, CitationCoverage["kinds"][number]>();
  const problems: CitationCoverage["problems"] = [];

  const check = (kind: string, claim: string, evidence: Evidence[]) => {
    const k = kinds.get(kind) ?? {
      kind,
      total: 0,
      cited: 0,
      bestTier: { T1: 0, T2: 0, T3: 0, T4: 0 },
    };
    kinds.set(kind, k);
    k.total++;
    const own = problemsWith(evidence, sources);
    problems.push(...own.map((problem) => ({ kind, claim, problem })));
    if (own.length) return;
    k.cited++;
    k.bestTier[evidence.map((e) => sources.get(e.sourceId)!.tier).sort()[0]!]++;
  };

  const slug = new Map(corpus.organizations.map((o) => [o.id, o.slug]));
  for (const a of corpus.assertions)
    check("fact", `${slug.get(a.subjectId) ?? a.subjectId} ${a.predicate} [${a.id}]`, a.evidence);
  for (const r of corpus.rounds) {
    const round = `${slug.get(r.companyId) ?? r.companyId} ${r.id}`;
    check("round", round, r.evidence);
    for (const d of r.disclosures) check("round disclosure", `${round} ${d.id}`, d.evidence);
    for (const p of r.participations)
      check("round participant", `${round} ${p.reportedName}`, p.evidence);
  }
  for (const g of corpus.agreements) {
    check("agreement", g.id, g.evidence);
    // Disclosure rows are individually cited when the record has one evidence entry per row (the
    // importer's layout). Otherwise a row rests on the record-level citations, reported separately
    // so the less precise case stays visible.
    const aligned = g.evidence.length === g.disclosureRows.length;
    const rowKind = aligned ? "agreement row" : "agreement row (record-level citation)";
    g.disclosureRows.forEach((row, i) =>
      check(rowKind, `${g.id} ${row.reportingPeriod}`, aligned ? [g.evidence[i]!] : g.evidence),
    );
    g.valueStatements.forEach((v, i) =>
      check("agreement value statement", `${g.id} #${i + 1}`, v.evidence),
    );
    g.allocations.forEach((al, i) =>
      check("agreement allocation", `${g.id} #${i + 1}`, al.evidence),
    );
  }
  for (const q of corpus.acquisitions) check("acquisition", q.id, q.evidence);

  const list = [...kinds.values()];
  return {
    kinds: list,
    problems,
    total: list.reduce((n, k) => n + k.total, 0),
    cited: list.reduce((n, k) => n + k.cited, 0),
  };
}

const MAX_PROBLEMS = 40;

export function formatCoverage({ kinds, problems, total, cited }: CitationCoverage): string {
  const row = (kind: string, ...cells: (string | number)[]) =>
    kind.padEnd(28) + cells.map((c) => String(c).padEnd(9)).join("");
  const lines = [
    row("claim kind", "claims", "cited", "best T1", "best T2", "best T3"),
    ...kinds.map((k) =>
      row(k.kind, k.total, k.cited, k.bestTier.T1, k.bestTier.T2, k.bestTier.T3 + k.bestTier.T4),
    ),
  ];
  const share = total ? ((cited / total) * 100).toFixed(1) : "100.0";
  lines.push(`\n${cited} of ${total} claims have a usable citation (${share}%).`);
  if (problems.length) lines.push(`\n${problems.length} problem(s):`);
  for (const p of problems.slice(0, MAX_PROBLEMS))
    lines.push(`  [${p.kind}] ${p.claim}: ${p.problem}`);
  if (problems.length > MAX_PROBLEMS) lines.push(`  … and ${problems.length - MAX_PROBLEMS} more`);
  return lines.join("\n");
}
