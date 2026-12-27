/** Read-only triage of held name-only candidates. Never links, accepts or writes research records. */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { append } from "../../../../src/domain/collections";
import { PROVINCES } from "../../../../src/domain/provinces";
import type { Corpus } from "../../../../src/domain/schema/corpus";
import { loadResearchCorpus } from "../../../research/load";
import { nameKeys, postalFsa } from "../../../research/names";
import { readColumns } from "../csv";
import { compare, locatorMatches, parseLocator } from "../locators";
import { assertCacheDir, writeReviewOutputs } from "../output";
import {
  isIndividual,
  referenceColumn,
  sourceColumns,
  statedBy,
  toRow,
  validateHeader,
} from "../tbs";
import type { Cells, DatasetKind, Row } from "../tbs";
import { markdownTable, norm, runAsScript, unique } from "../util";

export type ResearchProfile = ReturnType<typeof profilesFromCorpus>[number];
export type HeldRow = ReturnType<typeof heldRow>;
type Verdict = "clearly_not" | "plausible" | "unknown";

const PROVINCE_CODES = new Map<string, string>([
  ...PROVINCES.map(([code, name]) => [norm(name), code] as const),
  ["colombie britannique", "BC"],
  ["nouveau brunswick", "NB"],
  ["nouvelle ecosse", "NS"],
  ["ile du prince edouard", "PE"],
  ["terre neuve et labrador", "NL"],
  ["territoires du nord ouest", "NT"],
]);
/** Bilingual cells read "English|French". */
const variants = (text: string | null) => (text ?? "").split("|").map(norm).filter(Boolean);
const provinces = (text: string | null) =>
  variants(text).flatMap(
    (p) => PROVINCE_CODES.get(p) ?? (/^[a-z]{2}$/.test(p) ? p.toUpperCase() : []),
  );
const postalAreas = (text: string | null) => [postalFsa(text) ?? []].flat();

/** Any hard rejection must be a contradiction with every recorded alternative. */
export function classifyHeldRow(row: HeldRow, profile: ResearchProfile) {
  const reasons: string[] = [];
  const supports: string[] = [];
  const missing = [
    "No independent matching identifier anchor established; held name_only, not accepted",
  ];
  const { locations } = profile;

  const names = profile.legalNames.flatMap(nameKeys);
  const sourceNames = nameKeys(row.name);
  if (!names.length || !row.name.trim())
    missing.push("Legal name on record or source name missing");
  else if (sourceNames.some((name) => names.includes(name)))
    supports.push("Same normalized legal name");
  else
    reasons.push(
      "Legal name differs from every recorded legal name beyond punctuation, case or legal-form suffix",
    );

  const years = profile.foundedYears.filter((y) => Number.isInteger(y) && y >= 1000 && y <= 9999);
  const earliest = Math.min(...years);
  if (!years.length) missing.push("No structured founding year or incorporation date on record");
  if (!row.startOn)
    missing.push(
      "Agreement start date not stated; award/amendment date does not establish commencement",
    );
  else if (Number(row.startOn.slice(0, 4)) < earliest && years.length)
    reasons.push(
      `Agreement started ${row.startOn}, before every recorded founding year (earliest ${earliest})`,
    );

  /** One location without the detail is enough to keep a difference from being a contradiction. */
  function comparePlaces(what: string, stated: string[], recorded: string[][], same: string) {
    const known = unique(recorded.flat());
    if (!known.length || !stated.length) return;
    if (stated.some((place) => known.includes(place))) supports.push(same);
    else if (recorded.every((places) => places.length))
      reasons.push(
        `Source ${what} ${stated.join("/")} differs from every location on record (${known.join("/")})`,
      );
  }
  const rowProvinces = provinces(row.province);
  const rowAreas = postalAreas(row.postalArea);
  const recordedProvinces = locations.map((l) => provinces(l.province));
  const recordedAreas = locations.map((l) => postalAreas(l.postalArea));
  comparePlaces(
    "province",
    rowProvinces,
    recordedProvinces,
    "Same province as a recorded location",
  );
  comparePlaces(
    "postal area",
    rowAreas,
    recordedAreas,
    "Same postal area as a recorded location; still held pending identity review",
  );
  const located =
    [...recordedProvinces, ...recordedAreas].flat().length > 0 || locations.some((l) => l.city);
  if (!located) missing.push("Company location not recorded");
  if (!rowProvinces.length && !rowAreas.length && !row.city)
    missing.push("Source city, province and postal area missing");
  const cities = locations.flatMap((l) => variants(l.city));
  if (variants(row.city).some((city) => cities.includes(city)))
    supports.push("Same city as a recorded location");
  if (profile.departments.includes(row.department))
    supports.push("Same department as an agreement already on record");
  const { programme } = row;
  if (programme && profile.programmes.some((p) => norm(p) === norm(programme)))
    supports.push("Same programme as an agreement already on record");

  let verdict: Verdict = "clearly_not";
  if (!reasons.length) {
    const sufficient = names.length && sourceNames.length && (years.length || located);
    verdict = sufficient ? "plausible" : "unknown";
    reasons.push(
      sufficient
        ? "No hard contradiction found; identity remains unconfirmed"
        : "Research record lacks enough identity, chronology or location data to judge",
    );
  }
  return { verdict, reasons, supports, missing };
}

const HeldCandidate = z.object({
  dataset: z.enum(["contracts", "grants"]),
  locator: z.string(),
  method: z.string(),
  candidates: z.array(z.string()),
});
type HeldCandidate = z.infer<typeof HeldCandidate>;
interface TriageOptions extends Record<DatasetKind, string> {
  root: string;
  candidates: HeldCandidate[];
  profiles: ResearchProfile[];
  out: string;
}

const Text = z.string().regex(/\S/).nullable().catch(null);
const Location = z.object({ province: Text, city: Text, postalCode: Text });
const DepartmentId = z.object({ system: z.literal("tbs-owner-org"), value: z.string() });
const isText = (value: unknown): value is string => typeof value === "string";

export function profilesFromCorpus(corpus: Corpus, slugs: string[]) {
  const isLive = (record: { verification: string }) =>
    !["rejected", "retracted"].includes(record.verification);
  const live = corpus.assertions.filter(isLive);
  const programs = new Map(corpus.programs.map((p) => [p.id, p.name]));
  const departments = new Map<string, string[]>();
  for (const a of live) {
    const id = a.predicate === "registry_id" ? DepartmentId.safeParse(a.value).data : undefined;
    if (id) append(departments, a.subjectId, id.value);
  }
  return corpus.organizations
    .filter((org) => slugs.includes(org.slug))
    .map((org) => {
      const facts = live.filter((a) => a.subjectId === org.id);
      const values = (...predicates: string[]): unknown[] =>
        facts.filter((a) => predicates.includes(a.predicate)).map((a) => a.value);
      const agreements = corpus.agreements.filter(
        (g) =>
          isLive(g) &&
          g.parties.some((p) => p.orgId === org.id && p.evidenceStrength === "party_of_record"),
      );
      return {
        orgId: org.id,
        slug: org.slug,
        legalNames: values("legal_name").filter(isText),
        foundedYears: values("founded_year").filter((year) => typeof year === "number"),
        locations: values("hq_location", "operations_location")
          .flatMap((value) => Location.safeParse(value).data ?? [])
          .map(({ postalCode, ...place }) => ({ ...place, postalArea: postalFsa(postalCode) })),
        departments: agreements.flatMap((g) =>
          g.parties
            .filter((p) => ["buyer", "funder"].includes(p.role))
            .flatMap((p) => departments.get(p.orgId) ?? []),
        ),
        programmes: agreements
          .flatMap((g) => [
            ...g.externalIds.filter((x) => x.system === "tbs-grants:program").map((x) => x.value),
            programs.get(g.programId ?? ""),
          ])
          .filter(isText),
        assertionIds: facts.map((a) => a.id).sort(compare),
      };
    });
}

function heldRow(row: Row, cells: Cells) {
  const contract = "reference_number" in row;
  const { startOn, total } = statedBy(row);
  const dates = [
    ["start", startOn],
    contract ? ["award", row.contract_date] : ["amendment", row.amendment_date],
  ] as const;
  const [dateBasis, date] = dates.find(([, stated]) => stated) ?? (["not_stated", null] as const);
  return {
    name: cells[contract ? "vendor_name" : "recipient_legal_name"]!,
    startOn,
    date,
    dateBasis,
    value: total,
    province: cells.recipient_province || null,
    city: cells.recipient_city || null,
    postalArea: postalFsa(cells[contract ? "vendor_postal_code" : "recipient_postal_code"]),
    department: cells.owner_org ?? "",
    programme: cells.prog_name_en || null,
  };
}

/** The rows the candidates cite, by dataset and reference; null for a row about a person. */
async function readCitedRows(files: Record<DatasetKind, string>, candidates: HeldCandidate[]) {
  const cited = new Map<string, ({ row: Row; cells: Cells } | null)[]>();
  for (const kind of ["contracts", "grants"] as const) {
    const own = candidates.filter((c) => c.dataset === kind);
    if (!own.length) continue;
    const references = new Set(
      own.map((c) => parseLocator(c.locator)?.get(referenceColumn[kind])).filter(Boolean),
    );
    const columns = [...sourceColumns[kind], "recipient_province", "recipient_city"];
    const rows = readColumns(files[kind], columns, (headers) => validateHeader(kind, headers));
    for await (const cells of rows) {
      const reference = cells[referenceColumn[kind]]!;
      if (!references.has(reference)) continue;
      const held = isIndividual(kind, cells) ? null : { row: toRow[kind](cells), cells };
      append(cited, `${kind}:${reference}`, held);
    }
  }
  return cited;
}

const rank = { plausible: 0, unknown: 1, clearly_not: 2 };
const escapeTags = (text: string) => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function triageHeldRows(options: TriageOptions) {
  const out = await assertCacheDir(options.root, options.out);
  const profiles = new Map(options.profiles.map((p) => [p.orgId, p]));
  const candidates = options.candidates.filter(
    (c) => c.method === "name_only" && c.candidates.some((id) => profiles.has(id)),
  );
  const cited = await readCitedRows(options, candidates);
  const counts: Record<Verdict, number> = { clearly_not: 0, plausible: 0, unknown: 0 };
  let skippedIndividualCandidates = 0;
  const rows = [];
  for (const candidate of candidates) {
    const { dataset, locator } = candidate;
    const fields = parseLocator(locator);
    const referenced = cited.get(`${dataset}:${fields?.get(referenceColumn[dataset])}`) ?? [];
    const matches = referenced.filter((held) => held && locatorMatches(fields!, held.row));
    if (!matches.length && referenced.includes(null)) {
      skippedIndividualCandidates++;
      continue;
    }
    const [only, another] = matches;
    const row = only && !another ? heldRow(only.row, only.cells) : undefined;
    const unreadable = {
      verdict: "unknown" as const,
      reasons: [
        matches.length
          ? "Locator matches multiple source rows; no unique row can be judged"
          : "Source row not found at the exact locator",
      ],
      supports: [],
      missing: ["Unique readable source row"],
    };
    for (const orgId of unique(candidate.candidates).sort(compare)) {
      const profile = profiles.get(orgId);
      if (!profile) continue;
      const verdict = row ? classifyHeldRow(row, profile) : unreadable;
      counts[verdict.verdict]++;
      rows.push({
        ...verdict,
        orgId,
        orgSlug: profile.slug,
        profileRecordIds: profile.assertionIds,
        dataset,
        locator,
        name: row?.name ?? null,
        date: row?.date ?? null,
        dateBasis: row?.dateBasis ?? "not_stated",
        value: row?.value ?? null,
        currency: row ? "CAD" : null,
      });
    }
  }
  rows.sort(
    (a, b) =>
      rank[a.verdict] - rank[b.verdict] ||
      compare(a.orgSlug, b.orgSlug) ||
      compare(a.locator, b.locator),
  );
  const summary = {
    inputCandidates: candidates.length,
    assessments: rows.length,
    skippedIndividualCandidates,
    counts,
  };
  const table = rows.map((r) => [
    r.orgSlug,
    r.locator,
    r.name ?? "not stated",
    `${r.date ?? "not stated"} (${r.dateBasis})`,
    r.value === null ? "not stated" : `CAD ${r.value}`,
    r.verdict,
    [...r.reasons, ...r.supports, ...r.missing].join("; "),
  ]);
  const markdown = `# Held name-only government rows

Triage only; no row is accepted and no research record is changed. These outputs are not evidence.

Scoped name_only entries: ${candidates.length}. Assessments: ${rows.length}. Individuals skipped: ${skippedIndividualCandidates}.
Plausible: ${counts.plausible}; unknown: ${counts.unknown}; clearly not: ${counts.clearly_not}.

Uses all recorded legal-name and location alternatives, including history; research may still be proposed. Only structured founding years can be compared: the current corpus has no incorporation-date field. Award or amendment dates never prove an agreement start date.

${markdownTable(
  [
    "Company",
    "Locator",
    "Name as stated",
    "Date (basis)",
    "Value",
    "Verdict",
    "Reasons, support and missing data",
  ],
  table.map((cells) => cells.map(escapeTags)),
)}
`;
  await mkdir(out, { recursive: true });
  await assertCacheDir(options.root, out);
  const result = { kind: "held-row-triage", evidence: false, ...summary, rows };
  await writeReviewOutputs(out, {
    "triage.json": JSON.stringify(result, null, 2) + "\n",
    "triage.md": markdown,
  });
  return { summary, rows };
}

const Plan = z.object({ candidates: z.array(HeldCandidate) });
const Tiers = z.object({ scope: z.object({ orgSlugs: z.array(z.string()) }) });

async function main(args: string[]): Promise<void> {
  const text = (value: string) => ({ type: "string", default: value }) as const;
  const { values } = parseArgs({
    args,
    options: {
      plan: text("research-cache/gov-linkage/plan-post/migration.json"),
      tiers: text("research-cache/tiers/tiers-2026-10-15.json"),
      research: text("research"),
      contracts: text("research-cache/gov-data/2026-10-13/contracts.csv"),
      grants: text("research-cache/gov-data/2026-10-13/grants.csv"),
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "gov-triage --out research-cache/gov-triage/<date> [--plan file --tiers file --research research --contracts file --grants file]\nRead-only triage, never acceptance. Defaults to the first-10 held-row plan and scope.",
    );
    return;
  }
  if (!values.out) throw new Error("--out inside research-cache/ is required");
  const root = process.cwd();
  await assertCacheDir(root, values.out);
  const { candidates } = Plan.parse(JSON.parse(readFileSync(values.plan, "utf8")));
  const { orgSlugs } = Tiers.parse(JSON.parse(readFileSync(values.tiers, "utf8"))).scope;
  const { corpus, issues } = loadResearchCorpus(resolve(values.research));
  if (!corpus) throw new Error(JSON.stringify(issues));
  const profiles = profilesFromCorpus(corpus, orgSlugs);
  if (profiles.length !== unique(orgSlugs).length)
    throw new Error("Tier scope contains organizations not found in the research corpus");
  const { contracts, grants, out } = values;
  const { summary } = await triageHeldRows({ root, contracts, grants, candidates, profiles, out });
  console.log(JSON.stringify(summary));
}
runAsScript(import.meta.url, main, "gov-triage: ");
