/**
 * Loading the lead-search data (`/data/<dataset>/leads.json`, then the file it names) and searching
 * it in the browser. It is fetched only when the leads page opens, and once per visit. The same
 * ranking code as the command-line search runs here (src/domain/leads/search.ts).
 */
import { useEffect, useSyncExternalStore } from "react";
import { DATASET } from "../../data/dataSource";
import {
  PAGE_LEADS,
  pause,
  unpackLeads,
  type LeadsStart,
  type PackedLeads,
} from "../../domain/leads/packed";
import type { SearchQuery } from "../../domain/leads/query";
import { termsOf } from "../../domain/leads/rank";
import { rankLeads } from "../../domain/leads/search";
import type { LeadsFile, SiteLead } from "../../domain/leads/siteData";
import { LEADS_FILE_VERSION } from "../../domain/leads/siteTypes";

export interface LeadsReady {
  status: "ready";
  /** The answer to an empty search, in order: what the page opens with. */
  first: SiteLead[];
  /** Its `leads` are at first only those of `first`; it can be searched once `rest` is "loaded". */
  data: LeadsFile;
  rest: "loading" | "loaded" | { error: string };
}
export type LeadsLoad =
  { status: "loading" } | { status: "missing" } | { status: "error"; message: string } | LeadsReady;

/** Why the leads could not be loaded, in words for the visitor. */
export class LeadsError extends Error {}

const DAMAGED = "The leads data arrived incomplete or damaged. Please try again.";

/**
 * The content of a data file, or null when the site does not have it. Always checked with the
 * server: the browser may have stored a file of an earlier release, or a failed answer that would
 * otherwise come back at every new attempt.
 */
async function read<T>(file: string): Promise<T | null> {
  const url = `${import.meta.env.BASE_URL}data/${DATASET}/${file}`;
  const res = await fetch(url, { cache: "no-cache" }).catch(() => {
    throw new LeadsError(
      "The leads data could not be reached. Check your connection and try again.",
    );
  });
  if (res.status === 404) return null;
  if (!res.ok)
    throw new LeadsError(`The leads data is unavailable right now (HTTP ${res.status}).`);
  const text = await res.text().catch(() => {
    throw new LeadsError(
      "The leads download was interrupted. Check your connection and try again.",
    );
  });
  try {
    return JSON.parse(text) as T;
  } catch {
    // Some hosts answer a missing file with their HTML page; anything else is a cut-off download.
    if (text.trimStart().startsWith("<")) return null;
    throw new LeadsError(DAMAGED);
  }
}

/**
 * Loads the leads in two steps and reports each: first the leads of the first screen, then all of
 * them. A build without lead data has no file: that is "missing", not an error. Full schema
 * validation happens when the files are written (pipeline), not here: a second pass over 8,000+
 * leads would be slow.
 */
export async function loadLeads(report: (load: LeadsLoad) => void): Promise<LeadsLoad> {
  const end = (load: LeadsLoad) => {
    report(load);
    return load;
  };
  let shown: Pick<LeadsReady, "first" | "data"> | undefined;
  try {
    const start = await read<LeadsStart>("leads.json");
    if (!start) return end({ status: "missing" });
    if (start.format !== "candef-leads" || !start.meta) throw new LeadsError(DAMAGED);
    if (start.version !== LEADS_FILE_VERSION)
      throw new LeadsError(
        "This version of CANDEF cannot read the leads data. Reloading the page usually fixes this.",
      );
    const { rest, ...file } = start;
    const first = await unpackLeads(start.leads);
    shown = { first, data: { ...file, leads: first } };
    let leads = first;
    if (rest) {
      report({ status: "ready", ...shown, rest: "loading" });
      const others = await read<PackedLeads>(rest);
      if (!others)
        throw new LeadsError(
          "The leads data was updated while this page was open. Try again to load the new version.",
        );
      leads = [...first, ...(await unpackLeads(others))];
    }
    if (leads.length !== file.meta.count) throw new LeadsError(DAMAGED);
    shown = { first, data: { ...file, leads } };
    report({ status: "ready", ...shown, rest: "loading" });
    // Reads the words of all leads in steps of 40 ms, so that no search has to wait for that.
    let started = performance.now();
    for (const lead of leads) {
      termsOf(lead);
      if (performance.now() - started < 40) continue;
      await pause();
      started = performance.now();
    }
    return end({ status: "ready", ...shown, rest: "loaded" });
  } catch (e) {
    // A file that parses but does not have the expected parts fails while it is unpacked.
    const message = e instanceof LeadsError ? e.message : DAMAGED;
    return end(
      shown
        ? { status: "ready", ...shown, rest: { error: message } }
        : { status: "error", message },
    );
  }
}

/** What the page shows now: one download and one index per visit, so coming back to it is instant. */
let current: LeadsLoad = { status: "loading" };
let running: Promise<LeadsLoad> | null = null;
const listeners = new Set<() => void>();
const show = (load: LeadsLoad) => {
  current = load;
  listeners.forEach((listener) => listener());
};

/** Loads the leads unless that has been done or is under way. After a failure it tries again. */
export function sharedLeads(): Promise<LeadsLoad> {
  if (running) return running;
  // Leads that are on the screen stay there during a second attempt, also when that fails.
  const shown = current.status === "ready" ? current : null;
  show(shown ? { ...shown, rest: "loading" } : { status: "loading" });
  running = loadLeads((load) =>
    show(shown && load.status === "error" ? { ...shown, rest: { error: load.message } } : load),
  ).then((load) => {
    if (failure(load)) running = null;
    return load;
  });
  return running;
}

const failure = (load: LeadsLoad) => {
  if (load.status === "error") return load.message;
  return load.status === "ready" && typeof load.rest === "object" ? load.rest.error : null;
};

/** Every lead, once they have all arrived; for the assistant, which may search at any moment. */
export async function allLeads(): Promise<LeadsFile> {
  const load = await sharedLeads();
  if (load.status === "ready" && load.rest === "loaded") return load.data;
  throw new LeadsError(failure(load) ?? "This edition of CANDEF does not include the lead search.");
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export function useLeads(): LeadsLoad {
  useEffect(() => void sharedLeads(), []);
  return useSyncExternalStore(subscribe, () => current);
}

/** The best leads for a query (100 unless it says otherwise), and how many matched in all. */
export function searchLeadsIn({ leads, meta }: LeadsFile, query: Partial<SearchQuery> = {}) {
  const q = { tiers: meta.tiers, limit: PAGE_LEADS, ...query };
  const ranked = rankLeads(leads, q, (line) => line.tags);
  return { total: ranked.length, hits: ranked.slice(0, q.limit).map(({ d }) => d) };
}
