/**
 * The key values of a record (amount with currency, date, name, number, place) and where the saved
 * copies and dataset rows it cites hold them. Used by the check and by verification reads. Pure:
 * copies and rows come in from outside.
 */
import type {
  Acquisition,
  Agreement,
  Assertion,
  Corpus,
  Evidence,
  FinancingRound,
  Provenance,
  Source,
} from "../../../src/domain/schema/corpus";
import { businessNumberRoot, nameKey, postalFsa } from "../names";
import { ownerRecords } from "../records";
import { legalFormClass } from "./company";
import {
  matchDate,
  matchIdentifier,
  matchMoney,
  matchName,
  matchPostalArea,
  matchProvince,
  matchTicker,
  matchYear,
  normalize,
  type Match,
  type MoneyValue,
} from "./match";

export type ResearchRecord = Assertion | FinancingRound | Agreement | Acquisition;
/** Normalized text of a capture, or null when it is missing, unreadable or changed. */
export type ReadCapture = (sourceId: string, captureId: string) => string | null;

/** Every record that can be proposed, by ID. */
export const recordsById = (corpus: Corpus) =>
  new Map<string, ResearchRecord>(ownerRecords(corpus).map(({ record }) => [record.id, record]));

/** The evidence of a record; a round's or an agreement's includes that of its parts. */
export function evidenceOf(record: Provenance): Evidence[] {
  const { disclosures = [], participations = [] } = record as Partial<FinancingRound>;
  const { valueStatements = [] } = record as Partial<Agreement>;
  return [record, ...disclosures, ...participations, ...valueStatements].flatMap(
    (part) => part.evidence,
  );
}

/** What a federal dataset row says about its company. Null: the dataset has no such column. */
export interface RowFacts {
  /** Names and cities are written "English|French"; each side is one entry. */
  names: string[];
  businessNumber: string | null;
  corporationNumber: string | null;
  cities: string[];
  province: string | null;
  postalCode: string | null;
}

const MATCHERS = {
  name: matchName,
  city: matchName,
  identifier: matchIdentifier,
  year: matchYear,
  date: matchDate,
  ticker: matchTicker,
  "postal area": matchPostalArea,
  province: matchProvince,
};

/** One key value of a record and how to find it in a page's normalized text. */
interface Part {
  /** Which part of the record: "value", "label", "disclosure d1 amount", "participant 2"… */
  part: string;
  kind: keyof typeof MATCHERS | "money";
  value: string;
  evidence: Evidence[];
  match: (text: string) => Match;
  /** Whether a dataset row says the same; null when the row does not speak of it. */
  inRow?: (row: RowFacts) => boolean | null;
}

const textPart = (
  part: string,
  kind: keyof typeof MATCHERS,
  value: string,
  evidence: Evidence[],
): Part => ({ part, kind, value, evidence, match: (text) => MATCHERS[kind](text, value) });
const moneyPart = (part: string, money: MoneyValue, evidence: Evidence[]): Part => ({
  part,
  kind: "money",
  value: `${money.amount} ${money.currency}`,
  evidence,
  match: (text) => matchMoney(text, money),
});

type Fields = Record<string, unknown>;
type PartsOf = (a: Assertion, fields: Fields) => Part[] | string | null;
const object = (x: unknown) => (typeof x === "object" ? x : null) as Fields | null;
const filled = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);

/** Equality of two short texts, ignoring accents, case and punctuation; null when the row has none. */
const plain = (s: string) => normalize(s).replace(/[^a-z0-9]/g, "");
const same = (inRow: string[], value: string) =>
  inRow.length ? inRow.some((x) => plain(x) === plain(value)) : null;

const placeParts: PartsOf = ({ evidence }, fields) => {
  const city = filled(fields.city);
  const province = filled(fields.province);
  const area = postalFsa(filled(fields.postalCode));
  const parts: Part[] = [];
  if (city)
    parts.push({
      ...textPart("city", "city", city, evidence),
      inRow: (row) => same(row.cities, city),
    });
  if (province)
    parts.push({
      ...textPart("province", "province", province, evidence),
      match: (page) => matchProvince(page, province, city),
      inRow: (row) => same(row.province ? [row.province] : [], province),
    });
  // Government rows are matched by this area, so it has to be seen as well.
  if (area)
    parts.push({
      ...textPart("postal area", "postal area", area, evidence),
      inRow: (row) => (row.postalCode ? postalFsa(row.postalCode) === area : null),
    });
  return parts.length ? parts : "no city, province or postal area";
};

/**
 * The facts code can look up, each with the values a copy has to hold. A string says what the record
 * lacks; null, that code cannot look this one up.
 */
const FACT_PARTS: Partial<Record<Assertion["predicate"], PartsOf>> = {
  legal_name: ({ value, evidence }) => {
    const name = String(value);
    const form = legalFormClass(name);
    const carries = (written: string) => {
      const rowForm = legalFormClass(written);
      return nameKey(written) === nameKey(name) && (!form || !rowForm || form === rowForm);
    };
    const inRow = (row: RowFacts) => (row.names.length ? row.names.some(carries) : null);
    return [{ ...textPart("value", "name", name, evidence), inRow }];
  },
  founded_year: (a) => [textPart("value", "year", String(a.value), a.evidence)],
  registry_id: ({ evidence }, { system, value }) => {
    const id = filled(value);
    if (!id) return "no identifier value";
    if (id.replace(/\D/g, "").length < 4) return null; // a department's code, for example
    const inRow = ({ businessNumber, corporationNumber }: RowFacts) => {
      if (system === "corporations-canada")
        return same(corporationNumber ? [corporationNumber] : [], id);
      if (system !== "cra-bn" || !businessNumber) return null;
      return businessNumberRoot(businessNumber) === businessNumberRoot(id);
    };
    return [{ ...textPart("value", "identifier", id, evidence), inRow }];
  },
  public_listing: (a, fields) => {
    const ticker = filled(fields.ticker);
    return ticker ? [textPart("ticker", "ticker", ticker, a.evidence)] : "no ticker";
  },
  hq_location: placeParts,
  operations_location: placeParts,
  total_raised_as_stated: (a, fields) => {
    // Records store the total as { money: { amount, currency, asStated } }.
    const money = object(fields.money) ?? fields;
    const amount = filled(money.amount);
    if (!amount) return "no stated amount";
    const currency = String(money.currency ?? "unknown");
    const asStated = String(money.asStated ?? "");
    return [moneyPart("amount", { amount, currency, asStated }, a.evidence)];
  },
};

/**
 * The key values of a fact, or of a financing round with its disclosures and participants. A string
 * says what the record lacks; null means code has nothing to look up for this kind of record.
 */
export function recordParts(record: ResearchRecord): Part[] | string | null {
  if ("predicate" in record)
    return FACT_PARTS[record.predicate]?.(record, object(record.value) ?? {}) ?? null;
  if (!("disclosures" in record)) return null;
  const label = record.roundLabelAsStated;
  const parts = [
    ...(label ? [textPart("label", "name", label, record.evidence)] : []),
    ...record.disclosures.flatMap(({ id, date, amount: money, evidence }) => {
      const { amount } = money;
      const dated = textPart(`${id} date`, "date", date, evidence);
      return amount ? [dated, moneyPart(`${id} amount`, { ...money, amount }, evidence)] : dated;
    }),
    ...record.participations.map((p, i) =>
      textPart(`participant ${i} (${p.role})`, "name", p.reportedName, p.evidence),
    ),
  ];
  return parts.length ? parts : "no label, disclosure or participant";
}

/** Why an evidence item has no saved copy that may be used; null when it has one. */
export function captureProblem(e: Evidence, s: Source | undefined): string | null {
  if (!s) return "unknown source";
  const permission = s.permissions?.capture ?? "unknown";
  if (permission !== "allowed") return `capture permission ${permission}`;
  if (!s.captures?.length) return "no saved copy";
  if (!e.captureId) return "the evidence does not name the saved copy that exists";
  const capture = s.captures.find((c) => c.id === e.captureId);
  if (!capture) return `capture ${e.captureId} is not registered`;
  return capture.textSha256 ? null : "the saved copy has no text hash";
}

/** Kinds of value an official copy settles alone; an amount, date or ticker can stand there for another reason. */
const SETTLED = new Set<Part["kind"]>([
  "name",
  "city",
  "province",
  "postal area",
  "identifier",
  "year",
]);

/** Looks every value up in the usable copies and in the dataset rows cited for it. */
export function findValues(
  parts: Part[],
  sources: Map<string, Source>,
  read: ReadCapture,
  rowsOf: (e: Evidence) => RowFacts[],
) {
  return parts.map(({ part, kind, value, evidence, match, inRow = () => null }) => {
    const pages = evidence.flatMap((e) => {
      const source = sources.get(e.sourceId);
      const { sourceId, captureId } = e;
      if (!captureId || captureProblem(e, source)) return [];
      const { found, offset } = match(read(sourceId, captureId) ?? "");
      return found ? [{ sourceId, captureId, offset, official: source!.tier === "T1" }] : [];
    });
    // Rows count together: one cited row that says otherwise and none of them proves the value.
    const rows = evidence.flatMap((e) =>
      rowsOf(e).flatMap((row) => {
        const says = inRow(row);
        return says === null ? [] : [{ says, sourceId: e.sourceId }];
      }),
    );
    const row = rows.every((r) => r.says) ? rows[0] : undefined;
    const hit = pages[0] ?? (row && { sourceId: row.sourceId, captureId: null, offset: null });
    return {
      part,
      kind,
      value,
      found: !!hit,
      sourceId: hit?.sourceId ?? null,
      captureId: hit?.captureId ?? null,
      offset: hit?.offset ?? null,
      /** An official record (a dataset row or a T1 copy) holds it. */
      official: SETTLED.has(kind) && (!!row || pages.some((p) => p.official)),
    };
  });
}
export type FoundValue = ReturnType<typeof findValues>[number];
