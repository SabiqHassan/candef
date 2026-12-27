import { z } from "zod";
import { businessNumberRoot, nameKey, nameKeys } from "../../../research/names";
import { readCsv } from "../csv";
import { rowLocator } from "../locators";
import { isIndividual, recipientNames, sourceColumns, toRow, validateHeader } from "../tbs";
import type { Cells, DatasetKind } from "../tbs";
import { titleKey, type ApiRecord, type MetadataPort, type SearchPort } from "./client";

type CsvInput = AsyncIterable<string | Buffer>;
export interface PageOptions {
  maxPages: number;
  limit: number;
}
const allPages: PageOptions = { maxPages: 50, limit: 1000 };

/** An API row as the importer's allowlisted cells; a value that JSON may have altered is refused. */
function project(kind: DatasetKind, raw: ApiRecord): Cells {
  return Object.fromEntries(
    sourceColumns[kind].map((column) => {
      const value = raw[column] ?? "";
      const exact =
        typeof value === "number"
          ? Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
          : ["string", "boolean"].includes(typeof value);
      if (!exact) throw new Error(`Unsupported API cell in ${column}`);
      return [column, String(value)];
    }),
  );
}
export const locatorFor = (kind: DatasetKind, raw: ApiRecord): string =>
  rowLocator(kind, toRow[kind](project(kind, raw)));

// Live catalogue titles confirmed by package_show on 2026-10-16: contracts package
// d8f85d91-7dec-4fd1-8055-483b77225d8b (datastore resource fac950c0-00d5-4ec1-a4d3-9cbebf98a305,
// "Contracts over $10,000"); grants package 432527ab-7aac-45b5-81d6-7597107a7013 (resource
// 1d15a62f-5656-49ad-8c88-f40ce689d831).
export const PACKAGE_TITLES = {
  contracts: "Proactive Publication - Contracts",
  grants: "Proactive Disclosure - Grants and Contributions",
};
/** Package IDs/slugs are operator inputs. Never bless a supplied resource UUID without metadata. */
export async function discoverResource(
  client: MetadataPort,
  kind: DatasetKind,
  packageId: string,
  resourceId?: string,
) {
  const metadata = await client.packageShow(packageId);
  if (titleKey(metadata.title) !== titleKey(PACKAGE_TITLES[kind]))
    throw new Error(`${kind}: package title does not identify the requested dataset`);
  const candidates = metadata.resources.filter(
    (r) => r.datastore_active === true && (!resourceId || r.id === resourceId),
  );
  if (!candidates.length || candidates.length > 8)
    throw new Error(`${kind}: no bounded, active datastore resource candidates in package_show`);
  const matches = [];
  for (const { id } of candidates) {
    const { fields, total } = await client.search(id, { limit: 0 });
    const ids = new Set(fields.map((f) => f.id));
    if (ids.size !== fields.length) throw new Error("Duplicate API schema fields");
    if ([...sourceColumns[kind], "_id"].every((column) => ids.has(column)))
      matches.push({
        id,
        packageId: metadata.id,
        fields,
        total,
        hasReportingPeriod: ids.has("reporting_period"),
        nonTextFingerprintFields: fields
          .filter((f) => sourceColumns[kind].includes(f.id) && f.type !== "text")
          .map((f) => f.id),
        confirmedBy: "package_show membership/title + datastore_search limit=0 field schema",
      });
  }
  if (matches.length !== 1)
    throw new Error(
      `${kind}: ambiguous resource or missing importer fingerprint fields/_id; provide a resource ID from package_show`,
    );
  return matches[0]!;
}

/** Reads whole pages in order; `complete` once the total the server states has been read. */
export async function* readPages(
  client: SearchPort,
  resource: string,
  fields: string[],
  sort: string,
  { maxPages, limit }: PageOptions,
) {
  const ids = new Set<unknown>();
  let total: number | null = null;
  for (let pages = 1; pages <= maxPages; pages++) {
    const page = await client.search(resource, { fields, sort, offset: ids.size, limit });
    if (total !== null && total !== page.total)
      throw new Error("API total changed during paging; rerun discovery");
    total = page.total;
    for (const { _id: id } of page.records) {
      if (!Number.isSafeInteger(id) || ids.has(id))
        throw new Error("Invalid or repeated API _id during paging");
      ids.add(id);
    }
    const complete = ids.size >= total;
    yield { records: page.records, total, pages, complete };
    if (complete) return;
    if (!page.records.length) throw new Error("Empty page before API total");
  }
}
async function* localRecords(
  kind: DatasetKind,
  input: CsvInput,
  columns: readonly string[],
  onHeader?: (headers: string[]) => void,
) {
  let seen = false;
  yield* readCsv(
    input,
    (headers) => {
      validateHeader(kind, headers);
      seen = true;
      onHeader?.(headers);
    },
    (header) => columns.includes(header),
  );
  if (!seen) throw new Error(`${kind}: local CSV has no header`);
}

const invalidPeriod =
  "Invalid reporting_period; expected YYYY-YYYY-Q1 through Q4 with consecutive years";
export function periodKey(value: string): number {
  const [, from, to, quarter] = /^(\d{4})-(\d{4})-Q([1-4])$/.exec(value) ?? [];
  if (Number(to) !== Number(from) + 1) throw new Error(invalidPeriod);
  return Number(from) * 4 + Number(quarter);
}
export async function inspectLocal(kind: DatasetKind, input: CsvInput) {
  const summary = {
    rows: 0,
    newestPeriod: null as string | null,
    hasReportingPeriod: false,
    blankReportingPeriods: 0,
    invalidReportingPeriods: 0,
  };
  let newest = -Infinity;
  const records = localRecords(kind, input, ["reporting_period"], (headers) => {
    summary.hasReportingPeriod = headers.includes("reporting_period");
  });
  for await (const row of records) {
    summary.rows++;
    if (!summary.hasReportingPeriod) continue;
    const period = row.reporting_period!.trim();
    if (!period) {
      summary.blankReportingPeriods++;
      continue;
    }
    try {
      const key = periodKey(period);
      if (key > newest) {
        newest = key;
        summary.newestPeriod = period;
      }
    } catch {
      summary.invalidReportingPeriods++;
    }
  }
  return summary;
}
type LocalSummary = Awaited<ReturnType<typeof inspectLocal>>;

export async function newRows(
  client: SearchPort,
  resource: string,
  kind: DatasetKind,
  local: LocalSummary,
  since: string,
  options = allPages,
) {
  const { newestPeriod } = local;
  const threshold =
    newestPeriod && periodKey(newestPeriod) > periodKey(since) ? newestPeriod : since;
  const result = {
    status: "ok",
    complete: false,
    apiScanComplete: false,
    localPeriodsComplete:
      local.hasReportingPeriod &&
      local.blankReportingPeriods === 0 &&
      local.invalidReportingPeriods === 0,
    threshold,
    total: null as number | null,
    pages: 0,
    matched: 0,
    skippedIndividuals: 0,
    counts: [] as { department: string; period: string; count: number }[],
    leads: [] as { department: string; period: string; locator: string }[],
  };
  if (!newestPeriod)
    return {
      ...result,
      status: "unsupported",
      reason: local.hasReportingPeriod
        ? "Local CSV has no nonblank reporting_period; no local newest period can be established."
        : "Local CSV has no reporting_period. Dates are not substituted for publication periods.",
    };
  const fields = [...new Set([...sourceColumns[kind], "reporting_period", "_id"])];
  const sort = "reporting_period desc, _id asc";
  let previous = Infinity;
  for await (const page of readPages(client, resource, fields, sort, options)) {
    result.total = page.total;
    result.pages = page.pages;
    result.apiScanComplete = page.complete;
    for (const raw of page.records) {
      const period = typeof raw.reporting_period === "string" ? raw.reporting_period.trim() : "";
      const key = periodKey(period);
      if (key > previous) throw new Error("API reporting_period sort is not monotonic");
      previous = key;
      if (key <= periodKey(threshold)) {
        result.apiScanComplete = true;
        continue;
      }
      if (isIndividual(kind, raw)) {
        result.skippedIndividuals++;
        continue;
      }
      const department = String(raw.owner_org ?? "").trim();
      if (!department) throw new Error("API row lacks department; counts cannot be attributed");
      result.leads.push({ department, period, locator: locatorFor(kind, raw) });
      const counter = result.counts.find((c) => c.department === department && c.period === period);
      if (counter) counter.count++;
      else result.counts.push({ department, period, count: 1 });
      result.matched++;
    }
    if (result.apiScanComplete) break;
  }
  result.counts.sort(
    (a, b) => a.department.localeCompare(b.department) || periodKey(a.period) - periodKey(b.period),
  );
  result.complete = result.apiScanComplete && result.localPeriodsComplete;
  return result;
}

const looksLikeBn = (text: string) => /^[\d\s-]+$|^\s*\d{9}/.test(text);
const QueryInputs = z.array(
  z.union([
    z
      .string()
      .transform((text): { name: string } | { businessNumber: string } =>
        looksLikeBn(text) ? { businessNumber: text } : { name: text },
      ),
    z.strictObject({ name: z.string() }),
    z.strictObject({ businessNumber: z.string() }),
  ]),
);
export function parseQueries(input: unknown) {
  if (!Array.isArray(input) || input.length > 1000)
    throw new Error("--names must contain a JSON list of at most 1000 names or business numbers");
  const parsed = QueryInputs.safeParse(input);
  if (!parsed.success)
    throw new Error(
      "Each query must be a string, {name: string}, or {businessNumber: string}; numeric JSON values are not accepted",
    );
  return parsed.data.map((query, index) =>
    "name" in query
      ? { index, kind: "name", key: nameKey(query.name) || null }
      : { index, kind: "businessNumber", key: businessNumberRoot(query.businessNumber) },
  );
}
type Query = ReturnType<typeof parseQueries>[number];

function invalidBn(kind: DatasetKind, row: ApiRecord): boolean {
  const bn = String(row.recipient_business_number ?? "");
  return kind === "grants" && bn.trim() !== "" && !businessNumberRoot(bn);
}
/** The queries a row answers; nothing is matched by part of a name. */
function matching(kind: DatasetKind, row: Cells, queries: Query[]): Query[] {
  const names = new Set(recipientNames(kind, row).flatMap(nameKeys));
  const bn = kind === "grants" ? businessNumberRoot(row.recipient_business_number ?? "") : null;
  return queries.filter(
    (q) => q.key !== null && (q.kind === "name" ? names.has(q.key) : q.key === bn),
  );
}
export async function lookup(
  client: SearchPort,
  resource: string,
  kind: DatasetKind,
  local: CsvInput,
  queries: Query[],
  options = allPages,
) {
  const hits = queries.map(() => [] as string[]);
  const result = {
    total: null as number | null,
    pages: 0,
    complete: false,
    localRows: 0,
    invalidBusinessNumberRows: 0,
    invalidLocalBusinessNumberRows: 0,
    skippedIndividuals: 0,
    businessNumberFieldAvailable: kind === "grants",
  };
  const fields = [...sourceColumns[kind], "_id"];
  for await (const page of readPages(client, resource, fields, "_id asc", options)) {
    result.total = page.total;
    result.pages = page.pages;
    result.complete = page.complete;
    for (const raw of page.records) {
      if (isIndividual(kind, raw)) {
        result.skippedIndividuals++;
        continue;
      }
      if (invalidBn(kind, raw)) {
        result.invalidBusinessNumberRows++;
        continue;
      }
      const matched = matching(kind, project(kind, raw), queries);
      if (!matched.length) continue;
      const locator = locatorFor(kind, raw);
      for (const { index } of matched) hits[index]!.push(locator);
    }
  }
  const needed = new Set(hits.flat());
  const present = new Set<string>();
  for await (const row of localRecords(kind, local, sourceColumns[kind])) {
    result.localRows++;
    if (isIndividual(kind, row)) continue;
    if (invalidBn(kind, row)) {
      result.invalidLocalBusinessNumberRows++;
      continue;
    }
    if (!matching(kind, row, queries).length) continue;
    const locator = locatorFor(kind, row);
    if (needed.has(locator)) present.add(locator);
  }
  const statusOf = (query: Query) => {
    if (query.key === null) return "invalid";
    return query.kind === "businessNumber" && kind === "contracts" ? "unsupported" : "valid";
  };
  return {
    ...result,
    queries: queries.map((query) => {
      const matches = hits[query.index]!;
      const missing = matches.filter((locator) => !present.has(locator));
      return {
        index: query.index,
        kind: query.kind,
        status: statusOf(query),
        apiMatches: matches.length,
        alreadyInLocal: matches.length - missing.length,
        notInLocal: missing.map((locator) => ({ locator })),
      };
    }),
  };
}
