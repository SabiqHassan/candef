import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useData } from "../../app/DataContext";
import { compareNames, type SnapshotIndex } from "../../domain";
import { financingCitations } from "../../domain/claims";
import { formatFinancingSummary, formatPartialDate } from "../../domain/format";
import type { FieldState, OrgView } from "../../domain/schema/snapshot";
import { listed, MARKET_LABEL, ofFamily } from "../../ui/facts";
import { CitationChips, EvidenceChips } from "../../ui/provenance";
import { useExplorerState } from "./explorerState";
import { OrgLink } from "./Panel";
import styles from "./explorer.module.css";

/**
 * Rows rendered at first and added per step. Rendering every company at once cost 2 s and 142,000
 * DOM nodes at 3,000 companies (bench/stress); the rest render as the reader scrolls or asks.
 */
const LIST_PAGE = 100;

const contractsOf = (c: OrgView, ix: SnapshotIndex) =>
  ofFamily(ix.agreementsByOrg.get(c.id) ?? [], "procurement").length;

/** The table's columns; those with a key to sort by have a button for a header. */
const COLUMNS: {
  id: string;
  label: string;
  numeric?: boolean;
  sortKey?: (c: OrgView, ix: SnapshotIndex) => string | number;
}[] = [
  { id: "name", label: "Company", sortKey: (c) => c.name },
  { id: "sector", label: "Sector", sortKey: (c) => c.segment.value?.sectorLabel ?? "" },
  { id: "province", label: "Province", sortKey: (c) => c.hq.value?.province ?? "" },
  { id: "status", label: "Status" },
  { id: "stage", label: "Latest round", sortKey: (c) => c.financing?.latestStage ?? "" },
  { id: "capital", label: "Disclosed capital", numeric: true },
  { id: "contracts", label: "Procurement contracts", numeric: true, sortKey: contractsOf },
];

/**
 * Accessible table view of the filtered universe. Also the automatic fallback when 3D is
 * unavailable; it offers the same selection, card and dossier as the graph.
 */
export function ListMode({
  companies,
  reason,
  networkLabel,
  left,
  right,
}: {
  companies: OrgView[];
  reason: string | null;
  /** The network view the visitor returns to ("2D" or "3D"). */
  networkLabel: string;
  left: number;
  right: number;
}) {
  const ix = useData();
  const { state, update } = useExplorerState();
  const selected = state.sel;
  const [sort, setSort] = useState({ id: "name", dir: 1 });
  const rows = useMemo(() => {
    const { sortKey } = COLUMNS.find((c) => c.id === sort.id)!;
    // Keys are computed once per sort, not inside every comparison.
    const keyed = companies.map((c) => ({ c, key: sortKey!(c, ix) }));
    const compare = (a: string | number, b: string | number) =>
      typeof a === "number" ? a - Number(b) : compareNames(a, String(b));
    return keyed.sort((a, b) => compare(a.key, b.key) * sort.dir).map(({ c }) => c);
  }, [companies, sort, ix]);

  // Progressive rendering. The limit belongs to one row set, so a fresh result or a new order
  // starts from the first page again.
  const [paging, setPaging] = useState({ rows, limit: LIST_PAGE });
  const limit = paging.rows === rows ? paging.limit : LIST_PAGE;
  // A selected company (for example from a shared link) is always rendered.
  const selectedIndex = rows.findIndex((c) => c.id === selected);
  const shown = Math.min(rows.length, Math.max(limit, selectedIndex + 1));
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  // A new row set starts at the top; otherwise the old scroll offset would sit at the end of the
  // shorter first page and immediately load the next one.
  useEffect(() => {
    scroller.current!.scrollTop = 0;
  }, [rows]);
  useEffect(() => {
    if (shown >= rows.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setPaging({ rows, limit: shown + LIST_PAGE });
      },
      { root: scroller.current, rootMargin: "600px 0px" },
    );
    observer.observe(sentinel.current!);
    return () => observer.disconnect();
  }, [shown, rows]);

  return (
    <div ref={scroller} className={styles.listMode} style={{ left: left + 16, right: right + 16 }}>
      {reason ? (
        <p className={styles.fallback} role="status">
          {reason} Showing the list view instead; every company, card and dossier remains available.
        </p>
      ) : (
        <p className={styles.small}>
          {companies.length} {companies.length === 1 ? "company" : "companies"}.{" "}
          <button className={styles.linkBtn} onClick={() => update({ view: "graph" })}>
            Return to the {networkLabel} network
          </button>
        </p>
      )}
      {/* Phones hide the column headers (rows stack), so sorting moves to this control. */}
      <div className={styles.mobileSort}>
        <label>
          Sort by
          <select value={sort.id} onChange={(e) => setSort({ ...sort, id: e.target.value })}>
            {COLUMNS.filter((c) => c.sortKey).map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-label={sort.dir === 1 ? "Ascending order" : "Descending order"}
          onClick={() => setSort({ ...sort, dir: -sort.dir })}
        >
          {sort.dir === 1 ? "↑" : "↓"}
        </button>
      </div>
      <table className={styles.table}>
        <caption className="visually-hidden">Companies matching the current filters</caption>
        <thead>
          <tr>
            {COLUMNS.map(({ id, label, numeric, sortKey }) => {
              const sorted = sort.id === id;
              const order = sort.dir === 1 ? "ascending" : "descending";
              return (
                <th
                  key={id}
                  scope="col"
                  className={numeric ? "num" : undefined}
                  aria-sort={sortKey && (sorted ? order : "none")}
                >
                  {sortKey ? (
                    <button onClick={() => setSort({ id, dir: sorted ? -sort.dir : 1 })}>
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, shown).map((c) => (
            <ListRow key={c.id} c={c} selected={selected === c.id} />
          ))}
        </tbody>
      </table>
      <div ref={sentinel} aria-hidden="true" />
      {rows.length > LIST_PAGE && (
        <p className={styles.small} role="status">
          Showing {shown} of {rows.length} companies.{" "}
          {shown < rows.length && (
            <button
              className={styles.linkBtn}
              onClick={() => setPaging({ rows, limit: shown + LIST_PAGE })}
            >
              Show {Math.min(LIST_PAGE, rows.length - shown)} more
            </button>
          )}
        </p>
      )}
    </div>
  );
}

const State = ({ state, children }: { state: FieldState; children: string }) => (
  <span data-state={state}>{children}</span>
);

/** One company row. Memoised so a selection re-renders two rows, not the whole list. */
const ListRow = memo(function ListRow({ c, selected }: { c: OrgView; selected: boolean }) {
  const ix = useData();
  const citations = financingCitations(ix, c);
  const { financing, segment, hq, research } = c;
  const researched = research.financing?.state !== "not_researched";
  const known = researched && financing?.roundsKnown ? financing : null;
  const capital = known && formatFinancingSummary(known);
  let noRound = <State state="not_found">None found</State>;
  // Rounds that are reported but not verified are neither "none found" nor a verified round.
  if (ix.roundsByCompany.get(c.id)?.length)
    noRound = <State state="unconfirmed">Reported, not yet verified</State>;
  if (!researched) noRound = <State state="not_researched">Not yet researched</State>;
  return (
    <tr aria-selected={selected}>
      <th scope="row">
        <OrgLink id={c.id} />
      </th>
      <td data-label="Sector">
        {segment.value?.sectorLabel ?? <State state={segment.state}>Unclassified</State>}{" "}
        <EvidenceChips
          assertionIds={segment.assertionIds}
          basis={segment.epistemic === "analyst_interpretation" ? "interpretation" : "sourced"}
        />
      </td>
      <td data-label="Province">
        {hq.value?.province ?? <State state={hq.state}>Not stated</State>}{" "}
        <EvidenceChips assertionIds={hq.assertionIds} />
      </td>
      <td
        data-label="Status"
        data-derived="listing and ownership facts cited on the card and dossier"
      >
        {listed(
          MARKET_LABEL[c.marketStatus],
          c.ownership.status === "subsidiary" && "Subsidiary",
          c.operating === "acquired" && "Acquired",
        )}{" "}
        <EvidenceChips assertionIds={[...c.listing.assertionIds, ...c.ownership.assertionIds]} />
      </td>
      <td data-label="Latest round">
        {financing?.latestStage ??
          (known
            ? `Stage not stated${known.latestRoundDate ? `, ${formatPartialDate(known.latestRoundDate)}` : ""}`
            : noRound)}{" "}
        <CitationChips citations={citations.latest} />
      </td>
      <td className="num" data-label="Disclosed capital">
        {capital ? (
          <span data-state={NO_AMOUNT[capital.headline]} title={capital.note}>
            {capital.headline}
          </span>
        ) : (
          noRound
        )}{" "}
        <CitationChips citations={citations.total} basis="derived" />
      </td>
      <td
        className="num"
        data-label="Procurement contracts"
        data-derived="procurement contracts listed in the dossier"
      >
        {research.agreements?.state === "not_researched" && !ix.agreementsByOrg.has(c.id)
          ? "Not yet researched"
          : contractsOf(c, ix)}
      </td>
    </tr>
  );
});

/** Headlines that are words, not figures. */
const NO_AMOUNT: Record<string, string> = { Undisclosed: "undisclosed", "No total": "no_total" };
