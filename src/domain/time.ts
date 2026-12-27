/**
 * The time view (docs/TIME_VIEW.md): when each relationship line's records happened, and the
 * filter that shows the network as of a year. Pure functions shared by the compiler (which writes
 * a timeline on every single relationship) and the explorer (which filters by it).
 *
 * Honesty rules:
 * - Dates are the recorded partial ISO dates ("2019", "2019-05", "2019-05-14"); nothing is
 *   estimated. Filtering works at year precision, so a year-only date is never over-interpreted.
 * - A record without the date a mode needs is never placed in time: it is left out and counted
 *   (`undated`, `noEnd`), so the page can say how much is not shown.
 * - Bundles are recomputed from their surviving member relationships, so line thickness always
 *   means "relationships documented in the selected time", never the all-time count.
 */
import type { AgreementView, GraphEdgeView, RoundView, TimelineEntry } from "./schema/snapshot";

/** "began": relationships that started in or before the year. "active": running during the year. */
export type TimeMode = "began" | "active";

export interface TimeFilter {
  mode: TimeMode;
  year: number;
}

/** Why a record is shown or left out, most specific reason last. */
const STATUSES = ["out", "undated", "no_end", "in"] as const;
type EntryStatus = (typeof STATUSES)[number];

/** The calendar year of a partial ISO date, or null. */
export function yearOf(date: string | null | undefined): number | null {
  const year = /^(\d{4})(?:-|$)/.exec(date ?? "")?.[1];
  return year === undefined ? null : Number(year);
}

/**
 * The recorded dates, earliest first. Partial ISO dates of the same year order correctly as
 * strings; across precisions the year decides, which is all the filter uses.
 */
const sorted = (dates: (string | null)[]) => dates.filter((d) => yearOf(d) !== null).sort();
const earliest = (dates: (string | null)[]) => sorted(dates)[0] ?? null;

/**
 * One investor's entry for a round: the date of the tranche(s) the source says it joined, else the
 * round's first disclosure. An investor that joined only a later extension is not dated to the
 * first close.
 */
export function roundEntry(
  round: RoundView,
  investorId: string,
  style: TimelineEntry["style"],
): TimelineEntry {
  const joined = round.participants.find((p) => p.investorId === investorId)?.disclosureIds;
  const tranches = round.disclosures.filter((d) => joined?.includes(d.id));
  return {
    recordId: round.id,
    companyId: round.companyId,
    start: earliest(tranches.map((d) => d.date)) ?? earliest(round.disclosures.map((d) => d.date)),
    end: null,
    kind: "event",
    style,
    valueCad: null,
  };
}

/** Latest disclosed end date across an agreement's disclosure rows, or null. */
export const agreementEnd = (rows: { endOnAsStated: string | null }[]): string | null =>
  sorted(rows.map((r) => r.endOnAsStated)).at(-1) ?? null;

/** An agreement's entry: disclosed start (else announcement) to the latest disclosed end date. */
export function agreementEntry(
  agreement: AgreementView,
  companyId: string,
  style: TimelineEntry["style"],
): TimelineEntry {
  return {
    recordId: agreement.id,
    companyId,
    start: earliest([agreement.startOn, agreement.announcedOn]),
    end: agreementEnd(agreement.rows),
    kind: "period",
    style,
    valueCad: agreement.family === "procurement" ? (agreement.thresholdValueCad ?? 0) : null,
  };
}

/** Procurement only: the highest value behind a line. */
const highestValue = (parts: { valueCad: number | null }[]): number | null =>
  parts.reduce<number | null>(
    (high, { valueCad }) => (valueCad === null ? high : Math.max(high ?? 0, valueCad)),
    null,
  );

/** A relationship line as the records of `timeline` draw it. */
export const recordLine = <L extends object>(
  line: L,
  timeline: TimelineEntry[],
  recordIds = timeline.map((entry) => entry.recordId),
) => ({
  ...line,
  recordIds,
  style: timeline.find((entry) => entry.style === "dashed")?.style ?? ("solid" as const),
  weight: recordIds.length,
  valueCad: highestValue(timeline),
  timeline,
});

/** A bundle as its member lines draw it; an award to a consortium is on several of them. */
export const bundleLine = <L extends object>(line: L, members: GraphEdgeView[]) => ({
  ...line,
  recordIds: [...new Set(members.flatMap((m) => m.recordIds))],
  style: "solid" as const,
  weight: members.length,
  valueCad: highestValue(members),
  memberEdgeIds: members.map((m) => m.id),
});

export function entryStatus(entry: TimelineEntry, { mode, year }: TimeFilter): EntryStatus {
  const start = yearOf(entry.start);
  if (start === null) return "undated";
  if (mode === "began") return start <= year ? "in" : "out";
  if (entry.kind === "event") return start === year ? "in" : "out";
  if (start > year) return "out";
  const end = yearOf(entry.end);
  if (end === null) return "no_end";
  return end >= year ? "in" : "out";
}

export interface TimeStats {
  /** Distinct records shown. */
  shown: number;
  /** Distinct records left out because they have no start date. */
  undated: number;
  /** Distinct agreements left out of "active" because no end date is disclosed. */
  noEnd: number;
  /** Distinct records outside the selected time. */
  outside: number;
}

/**
 * The relationship lines of one lens as of a time filter. Returns the input unchanged (and no
 * stats) when there is no filter. Lines without a timeline (older snapshots) count as undated.
 */
export function applyTimeFilter(
  edges: GraphEdgeView[],
  filter: TimeFilter | null,
  /** False when grants are hidden: their records are then not counted in the stats either. */
  countGrants = true,
): { edges: GraphEdgeView[]; stats: TimeStats | null } {
  if (!filter) return { edges, stats: null };
  // A record can sit on several lines (one per investor) with different tranche dates: it counts as
  // shown if it is shown anywhere, and is otherwise reported by its most specific reason.
  const reasons = new Map<string, number>();
  const note = (recordId: string, status: EntryStatus) =>
    reasons.set(recordId, Math.max(reasons.get(recordId) ?? 0, STATUSES.indexOf(status)));

  const single = new Map<string, GraphEdgeView>();
  for (const line of edges) {
    if (line.kind === "bundle") continue;
    const counted = countGrants || line.kind !== "grant";
    if (counted && !line.timeline) for (const id of line.recordIds) note(id, "undated");
    const timeline = (line.timeline ?? []).filter((entry) => {
      const status = entryStatus(entry, filter);
      if (counted) note(entry.recordId, status);
      return status === "in";
    });
    const recordIds = [...new Set(timeline.map((entry) => entry.recordId))];
    if (recordIds.length) single.set(line.id, recordLine(line, timeline, recordIds));
  }

  const shown = edges.flatMap((line) => {
    if (line.kind !== "bundle") return single.get(line.id) ?? [];
    const members = (line.memberEdgeIds ?? []).flatMap((id) => single.get(id) ?? []);
    return members.length ? bundleLine(line, members) : [];
  });

  const count = (status: EntryStatus) =>
    [...reasons.values()].filter((reason) => STATUSES[reason] === status).length;
  return {
    edges: shown,
    stats: {
      shown: count("in"),
      undated: count("undated"),
      noEnd: count("no_end"),
      outside: count("out"),
    },
  };
}

/** First and last year the filter offers: earliest dated record to the later of the last record and the build year. */
export function timeExtent(
  edges: GraphEdgeView[],
  builtAt: string,
): { min: number; max: number } | null {
  const years = edges.flatMap((e) => (e.timeline ?? []).flatMap((t) => yearOf(t.start) ?? []));
  if (!years.length) return null;
  return { min: Math.min(...years), max: Math.max(...years, yearOf(builtAt) ?? 0) };
}

/** Plain-language description of a filter, for headings, status lines and screen readers. */
export function describeTimeFilter(filter: TimeFilter): string {
  return filter.mode === "began"
    ? `relationships that began by the end of ${filter.year}`
    : `relationships active during ${filter.year}`;
}
