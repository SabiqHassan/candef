/**
 * Explorer state lives in the URL (shareable views, back/forward work). Only transient UI state
 * (hover, zoom band, chooser) stays in React.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import type { CompanyFilters, MarketFilter } from "../../domain";
import type { TimeMode } from "../../domain/time";

export const LENSES = [
  {
    id: "capital",
    label: "Capital",
    summary: "Investors and the companies they have documented investments in",
  },
  {
    id: "contracts",
    label: "Government",
    summary: "Procurement contracts and grants between government bodies and companies",
  },
  {
    id: "industry",
    label: "Industry",
    summary: "Companies grouped by technology classification; no relationship lines",
  },
] as const;
export type Lens = (typeof LENSES)[number]["id"];
/** Network dimensions: the same network as the 3D constellation or as a flat 2D map. */
export type Mode = "3d" | "2d";

export interface ExplorerState extends CompanyFilters {
  lens: Lens;
  sel: string | null;
  view: "graph" | "list";
  /** 3D or 2D as named in the URL; null when it names none (desktop 3D, phones 2D). */
  mode: Mode | null;
  grants: boolean;
  directory: boolean;
  /** Time view: the selected year, or null for all years (docs/TIME_VIEW.md). */
  asof: number | null;
  tmode: TimeMode;
  /** Relationship lines whose records are open in the panel (clicked, or from a shared link). */
  rel: string[];
}

/** The value if it is one the setting knows. */
const known = <const T extends string>(value: string | null, values: readonly T[]) =>
  values.find((v) => v === value);

function parseState(params: URLSearchParams): ExplorerState {
  const asof = params.get("asof") ?? "";
  return {
    lens: LENSES.find((l) => l.id === params.get("lens"))?.id ?? "capital",
    q: params.get("q") ?? "",
    sector: params.get("sector") ?? "",
    province: params.get("province") ?? "",
    stage: params.get("stage") ?? "",
    market: (params.get("market") ?? "") as MarketFilter,
    sel: params.get("sel"),
    view: known(params.get("view"), ["list"]) ?? "graph",
    mode: known(params.get("mode"), ["2d", "3d"]) ?? null,
    grants: params.get("grants") !== "0",
    directory: params.get("dir") !== "0",
    asof: /^(19\d\d|20\d\d|2100)$/.test(asof) ? Number(asof) : null,
    tmode: known(params.get("tmode"), ["active"]) ?? "began",
    rel: [...new Set(params.get("rel")?.split(","))].filter(Boolean),
  };
}

/** The explorer's last address in this visit, so a dossier can lead back to the same view. */
let lastSearch = "";
export function explorerReturn(orgId: string): string {
  const params = new URLSearchParams(lastSearch);
  params.set("sel", orgId);
  params.delete("rel");
  return `/?${params}`;
}

/** What the address leaves out, because the page does the same without it. */
const DEFAULTS: Record<string, string> = {
  lens: "capital",
  grants: "true",
  directory: "true",
  tmode: "began",
};

export function useExplorerState() {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    lastSearch = params.toString();
  }, [params]);
  // The router hands out a new setter on every address change. Holding the latest one in a ref
  // keeps `update` itself stable, so memoised list rows are not re-rendered on every click.
  const setLatest = useRef(setParams);
  useLayoutEffect(() => {
    setLatest.current = setParams;
  });
  const state = useMemo(() => parseState(params), [params]);

  const update = useCallback((patch: Partial<ExplorerState>, replace = true) => {
    // Build from the live URL, not the router's: the router's is the one of the render that created
    // this callback, so a delayed update (the search box's 160 ms debounce) would otherwise
    // overwrite a selection made in the meantime.
    const now = new URLSearchParams(window.location.search);
    const next = new URLSearchParams(now);
    for (const [key, value] of Object.entries(patch)) {
      const text = String(value ?? "");
      const name = key === "directory" ? "dir" : key;
      if (text === (DEFAULTS[key] ?? "")) next.delete(name);
      else next.set(name, value === false ? "0" : text);
    }
    // Choosing what is already chosen (a double click) is not a step for the back button.
    if (next.toString() !== now.toString()) setLatest.current(next, { replace });
  }, []);

  return { state, update };
}
