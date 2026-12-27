import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { useData } from "../../app/DataContext";
import { compareNames, emptyFilters, institutionLabel, parseQuery, scoreOrg } from "../../domain";
import { STAGE_LABEL } from "../../domain/format";
import type { OrgView } from "../../domain/schema/snapshot";
import { useExplorerState, type Lens } from "./explorerState";
import { companyNoun, listed } from "../../ui/facts";
import { OrgLink } from "./Panel";
import styles from "./explorer.module.css";

interface Props {
  companies: OrgView[];
  onSelect: (id: string) => void;
  /**
   * List view already shows every company, so the directory shrinks to the search and filters
   * (UX review #7). The parent remounts the directory when this changes.
   */
  filtersOnly: boolean;
}

const PAGE = 120;
/** Fixed row height (CSS `.row`) so the company list can be windowed. */
export const ROW_H = 49;
const OVERSCAN = 10;

/** Rows to render for a scroll position: only the visible window plus a margin (M2). */
export function visibleWindow(count: number, scrollTop: number, viewport: number) {
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const end = Math.min(count, Math.ceil((scrollTop + viewport) / ROW_H) + OVERSCAN);
  return { start, end: Math.max(start, end) };
}

export function Directory({ companies, onSelect, filtersOnly }: Props) {
  const ix = useData();
  const { state } = useExplorerState();
  const { lens } = state;
  const institutions = useMemo(() => {
    if (lens === "industry") return [];
    const query = parseQuery(state.q);
    const size = (o: OrgView) => ix.portfolio.get(o.id)?.size ?? 0;
    return ix.snap.graph.lenses[lens].institutionIds
      .flatMap((id) => ix.org.get(id) ?? [])
      .filter((o) => scoreOrg(o, query))
      .sort((a, b) => size(b) - size(a) || compareNames(a.name, b.name));
  }, [ix, lens, state.q]);
  // A search for an investor or department finds no company: point at the match instead of a dead end.
  const otherMatches = state.q && companies.length === 0 ? institutions : [];
  return (
    <aside
      className={filtersOnly ? `${styles.directory} ${styles.directoryFilters}` : styles.directory}
      aria-label={filtersOnly ? "List filters" : "Company directory"}
    >
      <div className={styles.dirHead}>
        <Filters />
        {filtersOnly && otherMatches.length > 0 && (
          <ul className={styles.compactList} aria-label={`Matching ${institutionNoun(lens, 2)}`}>
            {otherMatches.slice(0, 8).map((o) => (
              <li key={o.id}>
                <OrgLink id={o.id} />
              </li>
            ))}
          </ul>
        )}
        {filtersOnly && (
          <p className={styles.small} role="status">
            {companies.length} {companies.length === 1 ? "company matches" : "companies match"}.
          </p>
        )}
      </div>
      {!filtersOnly && <Lists {...{ companies, institutions, otherMatches, onSelect }} />}
    </aside>
  );
}

const MARKETS: [string, string][] = [
  ["private", "Private"],
  ["public", "Public"],
];

/** The search box, the four filters and one chip for each that is set. */
function Filters() {
  const ix = useData();
  const { state, update } = useExplorerState();
  // The search box owns its text; the URL is updated after a short pause. Binding the input
  // directly to the (asynchronous) URL dropped characters when typing quickly.
  const [query, setQuery] = useState(state.q);
  const pending = useRef<number | undefined>(undefined);
  const lastSent = useRef(state.q);
  useEffect(() => {
    // Adopt external changes (back/forward, "Clear filters") without fighting the user's typing.
    if (state.q !== lastSent.current) {
      lastSent.current = state.q;
      setQuery(state.q);
    }
  }, [state.q]);
  useEffect(() => () => window.clearTimeout(pending.current), []);
  const changeQuery = (value: string, delay = 160) => {
    setQuery(value);
    window.clearTimeout(pending.current);
    if (delay) pending.current = window.setTimeout(() => send(value), delay);
    else send(value);
  };
  const send = (value: string) => {
    window.clearTimeout(pending.current);
    lastSent.current = value;
    update({ q: value });
  };

  const filters: [
    key: "sector" | "province" | "stage" | "market",
    label: string,
    any: string,
    options: [string, string][],
  ][] = [
    ["sector", "Sector", "All sectors", ix.sectors.map((s) => [s.id, s.label])],
    ["province", "Province", "All provinces", ix.provinces.map((p) => [p, p])],
    ["stage", "Latest verified funding stage", "Any funding stage", Object.entries(STAGE_LABEL)],
    ["market", "Public or private", "Public and private", MARKETS],
  ];
  const set = filters.filter(([key]) => state[key]);
  // An unknown ?market= value has no name to show, so it gets no chip.
  const chips = set.filter(([key]) => key !== "market" || MARKETS.some(([m]) => m === state[key]));
  return (
    <>
      <label className={styles.search}>
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search companies and institutions"
          placeholder="Search by name, sector or city"
          value={query}
          onChange={(e) => changeQuery(e.target.value)}
          // Clicking a company, "List" or "Clear filters" before the pause is over keeps the text.
          onBlur={() => send(query)}
        />
        {query && (
          <button aria-label="Clear search" onClick={() => changeQuery("", 0)}>
            <X size={14} />
          </button>
        )}
      </label>
      <div className={styles.filters}>
        {filters.map(([key, label, any, options]) => (
          <select
            key={key}
            aria-label={label}
            value={state[key]}
            onChange={(e) => update({ [key]: e.target.value })}
          >
            <option value="">{any}</option>
            {options.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        ))}
      </div>
      {(state.q || set.length > 0) && (
        <>
          <ul className={styles.chips} aria-label="Active filters">
            {state.q && <Chip label={`Search: ${state.q}`} onRemove={() => changeQuery("", 0)} />}
            {chips.map(([key, , , options]) => (
              <Chip
                key={key}
                label={options.find(([value]) => value === state[key])?.[1] ?? state[key]}
                onRemove={() => update({ [key]: "" })}
              />
            ))}
          </ul>
          <button
            className={styles.reset}
            onClick={() => {
              changeQuery("", 0);
              update(emptyFilters);
            }}
          >
            Clear filters
          </button>
        </>
      )}
    </>
  );
}

const Chip = ({ label, onRemove }: { label: string; onRemove: () => void }) => (
  <li>
    <button type="button" aria-label={`Remove filter: ${label}`} onClick={onRemove}>
      {label} <X size={11} aria-hidden="true" />
    </button>
  </li>
);

const portfolioSize = (n: number) => `${n} portfolio ${companyNoun(n)}`;

const scrollOf = (el: Element) => ({ top: el.scrollTop, height: el.clientHeight || 800 });

/** The companies, and in another tab the investors or government bodies of the current view. */
function Lists({
  companies,
  institutions,
  otherMatches,
  onSelect,
}: Omit<Props, "filtersOnly"> & { institutions: OrgView[]; otherMatches: OrgView[] }) {
  const ix = useData();
  const { state, update } = useExplorerState();
  const { lens } = state;
  const [tab, setTab] = useState<"companies" | "institutions">("companies");
  const [limit, setLimit] = useState(PAGE);
  const listRef = useRef<HTMLUListElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 800 });
  useEffect(() => {
    const el = listRef.current!;
    const ro = new ResizeObserver(() => setScroll(scrollOf(el)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    // A new result set starts at the top; a stale offset could point past the end of the list.
    const el = listRef.current!;
    el.scrollTop = 0;
    setScroll(scrollOf(el));
  }, [companies]);

  const showInstitutions = tab === "institutions" && lens !== "industry";
  const { start, end } = visibleWindow(companies.length, scroll.top, scroll.height);
  const row = (o: OrgView, dot: string | undefined, meta: string) => (
    <button
      className={state.sel === o.id ? styles.rowActive : styles.row}
      onClick={() => onSelect(o.id)}
    >
      <i className={dot} aria-hidden="true" />
      <span className={styles.rowText}>
        <span>{o.name}</span>
        <span className="muted tiny" data-derived="facts cited on the company card and dossier">
          {meta}
        </span>
      </span>
    </button>
  );
  return (
    <>
      <div className={styles.tabs} role="tablist" aria-label="Directory">
        <button role="tab" aria-selected={!showInstitutions} onClick={() => setTab("companies")}>
          Companies <span className="num">{companies.length}</span>
        </button>
        {lens !== "industry" && (
          <button
            role="tab"
            aria-selected={showInstitutions}
            onClick={() => setTab("institutions")}
          >
            {lens === "capital" ? "Investors" : "Government"}{" "}
            <span className="num">{institutions.length}</span>
          </button>
        )}
      </div>
      <ul
        className={styles.list}
        ref={listRef}
        onScroll={(e) => setScroll(scrollOf(e.currentTarget))}
      >
        {showInstitutions ? (
          <>
            {institutions.slice(0, limit).map((o) => (
              <li key={o.id}>
                {row(
                  o,
                  lens === "capital" ? styles.dotInvestor : styles.dotGov,
                  listed(
                    institutionLabel(o),
                    lens === "capital" &&
                      ix.portfolio.has(o.id) &&
                      portfolioSize(ix.portfolio.get(o.id)!.size),
                  ),
                )}
              </li>
            ))}
            {institutions.length > limit && (
              <li>
                <button className={styles.more} onClick={() => setLimit((l) => l + PAGE)}>
                  Show more
                </button>
              </li>
            )}
          </>
        ) : (
          <>
            {start > 0 && <li aria-hidden="true" style={{ height: start * ROW_H }} />}
            {companies.slice(start, end).map((c, i) => (
              <li key={c.id} aria-setsize={companies.length} aria-posinset={start + i + 1}>
                {row(
                  c,
                  styles.dotCompany,
                  listed(
                    c.segment.value?.label ?? "Unclassified",
                    c.hq.value?.province,
                    c.marketStatus === "public" && "public",
                    c.operating === "acquired" && "acquired",
                  ),
                )}
              </li>
            ))}
            {end < companies.length && (
              <li aria-hidden="true" style={{ height: (companies.length - end) * ROW_H }} />
            )}
            {ix.companies.length === 0 ? (
              <li className={styles.empty}>No companies are published yet.</li>
            ) : (
              companies.length === 0 && (
                <li className={styles.empty}>
                  No companies match these filters.{" "}
                  {otherMatches.length > 0 && (
                    <button onClick={() => setTab("institutions")}>
                      Show {otherMatches.length} matching{" "}
                      {institutionNoun(lens, otherMatches.length)}
                    </button>
                  )}{" "}
                  <button onClick={() => update(emptyFilters)}>Clear filters</button>
                </li>
              )
            )}
          </>
        )}
      </ul>
    </>
  );
}

function institutionNoun(lens: Lens, n: number) {
  if (lens === "capital") return n === 1 ? "investor" : "investors";
  return n === 1 ? "government body" : "government bodies";
}
