import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z, type ZodType } from "zod";
import { canonicalJson } from "../../compile/hash";
import { loadResearchCorpus } from "../../research/load";
import { existingIdentityMatches, readAliases } from "./migration";
import { columns, toCanadaBuysRow, validateHeader, type CanadaBuysRow } from "./canadabuys";
import { readCheckedColumns } from "./csv";
import { groupCanadaBuys, groupContracts, groupGrants, type MatchedRow } from "./group";
import { reconcileNumbers } from "./identity";
import { byId } from "./locators";
import {
  IndexEntity,
  assertMagnitudeCounts,
  assertNegativeControl,
  buildIndex,
  countMagnitude,
  matchRecipient,
  type RecipientIndex,
} from "./match";
import { physicalPath, writeReviewOutputs } from "./output";
import {
  createCanadaBuysReport,
  createReport,
  finishReport,
  recordMatch,
  renderReport,
  type MatchReport,
} from "./report";
import { scanTbs } from "./scan";
import { parseDate } from "./tbs";
import { increment, runAsScript } from "./util";

/** Resolves existing ancestors to block junction/symlink aliases into research as well. */
export async function assertOutputPath(output: string): Promise<string> {
  const isResearch = (path: string) => /(^|[\\/])research([\\/]|$)/i.test(path);
  const lexical = resolve(output);
  if (isResearch(lexical)) throw new Error("Refusing --out inside research/");
  const physical = await physicalPath(lexical);
  if (isResearch(physical)) throw new Error("Refusing --out resolving inside research/");
  return physical;
}

const text = { type: "string" } as const;
const datasets = ["contracts", "grants", "canadabuys"] as const;
function optionsFromArgs(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      out: text,
      index: text,
      bodies: text,
      contracts: text,
      "contracts-source": text,
      grants: text,
      "grants-source": text,
      canadabuys: text,
      "canadabuys-source": text,
      "max-per-org": text,
      date: text,
      research: text,
    },
  });
  const get = (key: keyof typeof values) => values[key]?.trim();
  const needed = (key: keyof typeof values) => {
    const value = get(key);
    if (!value) throw new Error(`Missing --${key}`);
    return value;
  };
  const date = get("date") ?? new Date().toISOString().slice(0, 10);
  if (!parseDate(date)) throw new Error("Invalid --date: expected a valid YYYY-MM-DD");
  const limit = get("max-per-org");
  if (limit !== undefined && (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))))
    throw new Error("Invalid --max-per-org: expected a nonnegative integer");
  for (const kind of datasets)
    if (Boolean(get(kind)) !== Boolean(get(`${kind}-source`)))
      throw new Error(`--${kind} and --${kind}-source must be supplied together`);
  if (!datasets.some(get))
    throw new Error("Supply --contracts, --grants or --canadabuys with its source ID");
  return {
    out: needed("out"),
    index: needed("index"),
    bodies: needed("bodies"),
    date,
    research: get("research"),
    maxPerOrg: limit === undefined ? undefined : Number(limit),
    tbsFiles: (["contracts", "grants"] as const).flatMap((kind) => {
      const path = get(kind);
      return path ? [{ kind, path }] : [];
    }),
    canadabuys: get("canadabuys"),
    sourceId: (kind: (typeof datasets)[number]) => get(`${kind}-source`) ?? "",
  };
}
async function readJson<T>(path: string, schema: ZodType<T>, problem: string): Promise<T> {
  const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
  if (!parsed.success) throw new Error(problem);
  return parsed.data;
}
const Bodies = z.record(
  z.string(),
  z.string().refine((id) => id.trim()),
);

async function scanCanadaBuys(
  path: string,
  index: RecipientIndex,
  report: MatchReport,
  magnitude: Map<string, number>,
): Promise<MatchedRow<CanadaBuysRow>[]> {
  const stats = createCanadaBuysReport();
  report.canadaBuys = stats;
  report.rowsByDataset.canadabuys = 0;
  const confirmed: MatchedRow<CanadaBuysRow>[] = [];
  for await (const record of readCheckedColumns(path, Object.values(columns), validateHeader)) {
    const row = toCanadaBuysRow(record);
    const recipient = {
      names: [row.supplierLegalName, row.supplierOperatingName].filter((name) => name.trim()),
      businessNumber: null,
      postal: row.supplierPostal || null,
    };
    const match = matchRecipient(recipient, index);
    recordMatch(report, "canadabuys", row.contractNumber || row.referenceNumber, recipient, match);
    countMagnitude(match, magnitude);
    stats.rowsRead++;
    increment(stats.countsByContractStatus, row.status || "not stated");
    stats.countsByMatchStatus[match.status]++;
    if (row.currencyDefaulted) stats.currencyCadPerPspcDocumentation++;
    if (row.endUserEntitiesName) increment(stats.endUserEntities, row.endUserEntitiesName);
    if (match.status === "confirmed") confirmed.push({ row, match });
  }
  return confirmed;
}

export async function runCli(args: string[]): Promise<MatchReport> {
  const options = optionsFromArgs(args);
  const output = await assertOutputPath(options.out);
  const entities = await readJson(
    options.index,
    z.array(IndexEntity),
    "Invalid index: expected entities with orgId, names, businessNumbers and postalFsas",
  );
  const bodies = await readJson(
    options.bodies,
    Bodies,
    "Invalid bodies: expected department-to-orgId string map",
  );
  const index = buildIndex(entities);
  assertNegativeControl(index);
  const report: MatchReport = createReport(options.date);
  const magnitude = new Map<string, number>();
  const linked = await scanTbs(options.tbsFiles, index, report, magnitude);
  const canadabuys = options.canadabuys
    ? await scanCanadaBuys(options.canadabuys, index, report, magnitude)
    : [];
  assertMagnitudeCounts(magnitude, report.rowsRead, options.maxPerOrg);

  const groupOptions = (kind: (typeof datasets)[number]) => ({
    bodies,
    sourceId: options.sourceId(kind),
    date: options.date,
  });
  const canadaBuysResult = groupCanadaBuys(canadabuys, groupOptions("canadabuys"));
  if (report.canadaBuys)
    report.canadaBuys.skippedCancelledGroups = canadaBuysResult.skippedCancelledGroups;
  const results = [
    groupContracts(linked.contracts, groupOptions("contracts")),
    groupGrants(linked.grants, groupOptions("grants")),
    canadaBuysResult,
  ];
  for (const { unmappedDepartments, warnings } of results) {
    for (const [department, count] of Object.entries(unmappedDepartments))
      increment(report.unmappedDepartments, department, count);
    report.warnings.push(...warnings);
  }
  const allAgreements = results.flatMap((r) => r.agreements);
  const reconciled = reconcileNumbers(allAgreements);

  const existing = options.research ? loadResearchCorpus(options.research).corpus?.agreements : [];
  if (!existing) throw new Error("Existing research corpus does not validate");
  const aliases = options.research ? readAliases(options.research) : [];
  const existingMatches = allAgreements
    .map((a) => ({
      id: a.id,
      existingIds: existingIdentityMatches(a, existing, aliases),
      reason: "Existing identity or alias; inspect migration plan instead of re-accepting",
    }))
    .filter((match) => match.existingIds.length);
  const suppressed = new Set(existingMatches.map((a) => a.id));
  const agreements = reconciled.agreements.filter((a) => !suppressed.has(a.id));
  report.proposedAgreements = agreements.length;
  finishReport(report);
  // Validate again immediately before writing, in case an existing ancestor changed.
  const checkedOutput = await assertOutputPath(output);
  await mkdir(checkedOutput, { recursive: true });
  await writeReviewOutputs(checkedOutput, {
    ".gitignore": "# Import proposals and raw inputs are private review artifacts.\n*\n",
    "proposed-agreements.json": JSON.stringify(agreements, null, 2) + "\n",
    "all-agreements.json": canonicalJson([...allAgreements].sort(byId)) + "\n",
    "linkage.json":
      canonicalJson({
        version: 1,
        decisions: linked.decisions,
        sourceRows: linked.sourceRows,
        identities: results.flatMap((r) => r.identities),
        reconciliation: reconciled.cases,
        existingMatches,
        warnings: report.warnings.filter((w) => w.reason.startsWith("group ")),
      }) + "\n",
    "match-report.json": canonicalJson(report) + "\n",
    "match-report.md":
      renderReport(report) +
      `\nDuplicate-number cases withheld: ${reconciled.cases.length}. Existing identities suppressed: ${existingMatches.length}. See linkage.json and run reconcile-cli.ts before acceptance.\n`,
  });
  return report;
}

runAsScript(import.meta.url, async (args) => {
  const report = await runCli(args);
  console.log(
    `Read ${report.rowsRead} rows; wrote ${report.proposedAgreements} proposed agreements.`,
  );
});
