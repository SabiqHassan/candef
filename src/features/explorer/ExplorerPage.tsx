import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  List,
  Maximize2,
  Minus,
  PanelLeft,
  Plus,
  RotateCcw,
  Search,
  Tag,
  Waypoints,
} from "lucide-react";
import { Link } from "react-router";
import { useData } from "../../app/DataContext";
import { emptyFilters, filterCompanies } from "../../domain";
import { describeTimeFilter, timeExtent, type TimeFilter } from "../../domain/time";
import { ZoomLevel, type EdgeClickEvent } from "../../graph/engine/types";
import { ErrorBoundary } from "../../ui/ErrorBoundary";
import { CompanyCard } from "./CompanyCard";
import { Directory } from "./Directory";
import type { GraphViewProps } from "./EngineView";
import { LENSES, useExplorerState, type Lens, type Mode } from "./explorerState";
import { LazyGraphView, LazyGraphView2D, NARROW } from "./graphLoader";
import { InstitutionPanel } from "./InstitutionPanel";
import { ListMode } from "./ListMode";
import { Select } from "./Panel";
import { RelationshipPanel } from "./RelationshipPanel";
import {
  buildLensScene,
  drawnCounts,
  edgeMask,
  nodeMask,
  relatedNodes,
  type LensScene,
} from "./sceneData";
import { TimeControl, timeStatus } from "./TimeControl";
import styles from "./explorer.module.css";
import { mapContext, prepare2D, sceneFor2D } from "./scene2d";

function useMediaQuery(q: string) {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** The height of an element, kept up to date. */
function useHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry!.contentRect.height));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, height] as const;
}

/**
 * Opening details moves keyboard and screen-reader users into them; closing returns them to the
 * control they came from. Not on first load (a shared link should not steal the focus).
 */
function usePanelFocus(panelKey: string | null) {
  const panel = useRef<HTMLElement>(null);
  const returnTo = useRef<Element | null>(null);
  const lastKey = useRef(panelKey);
  useEffect(() => {
    if (lastKey.current === panelKey) return;
    const wasOpen = lastKey.current !== null;
    lastKey.current = panelKey;
    const active = document.activeElement;
    if (panelKey) {
      if (!wasOpen) returnTo.current = active;
      // Never interrupts typing, and keeps the keyboard on the map when the choice was made there.
      const stay = active instanceof HTMLInputElement || !!active?.closest(".graph-host");
      if (!stay) panel.current?.focus({ preventScroll: true });
      return;
    }
    const back = returnTo.current;
    returnTo.current = null;
    if (active && active !== document.body) return;
    const target =
      back instanceof HTMLElement && back.isConnected ? back : document.getElementById("main");
    target?.focus({ preventScroll: true });
  }, [panelKey]);
  return panel;
}

export function ExplorerPage() {
  const ix = useData();
  const { meta, graph } = ix.snap;
  const { state, update } = useExplorerState();
  const { lens, sel, grants } = state;
  const narrow = useMediaQuery(NARROW);
  const wide = useMediaQuery("(min-width: 1700px)");
  const tight = useMediaQuery("(max-width: 1135px)");
  // Desktop opens the 3D constellation; phones open the flat 2D map unless the address names a mode.
  // If 3D cannot start (no WebGL, engine download failed) the 2D map takes its place, and if even
  // that cannot start, the list does.
  const [failed, setFailed] = useState<{ [mode in Mode]?: string }>({});
  const mode: Mode = failed["3d"] ? "2d" : (state.mode ?? (narrow ? "2d" : "3d"));
  const modeLabel = mode.toUpperCase();
  const fail = (reason: string) => setFailed((before) => ({ ...before, [mode]: reason }));
  const listMode = state.view === "list" || !!failed["2d"];
  const [zoom, setZoom] = useState<ZoomLevel>(ZoomLevel.Overview);
  const [labels, setLabels] = useState(true);
  const [command, setCommand] = useState<GraphViewProps["command"]>({ kind: "reset", nonce: 0 });
  const run = useCallback(
    (kind: GraphViewProps["command"]["kind"], nodes?: Iterable<number>, after?: number) =>
      setCommand(({ nonce }) => ({
        kind,
        nodes: nodes && Uint32Array.from(nodes),
        after,
        nonce: nonce + 1,
      })),
    [],
  );

  // Time view: the year range comes from the dated records of the current lens.
  const extent = useMemo(() => {
    if (lens === "industry") return null;
    const { edges, bundles } = graph.lenses[lens];
    return timeExtent([...edges, ...bundles], meta.builtAt);
  }, [graph, meta, lens]);
  const time: TimeFilter | null = useMemo(
    () =>
      state.asof === null || !extent
        ? null
        : { mode: state.tmode, year: Math.min(extent.max, Math.max(extent.min, state.asof)) },
    [state.asof, state.tmode, extent],
  );
  const scene = useMemo(() => buildLensScene(ix, lens, time, grants), [ix, lens, time, grants]);
  // 2D: the same scene with 2D positions, and the sector map for orientation.
  const drawn = useMemo(() => {
    if (mode === "3d") return { scene };
    const prepared = prepare2D(ix);
    return { scene: sceneFor2D(scene, prepared), context: mapContext(prepared, scene.lens) };
  }, [mode, scene, ix]);
  // Depends on the filter fields only: a selection must not produce a new list, because a new list
  // sends the directory and the table back to the top.
  const { q, sector, province, stage, market } = state;
  const filtered = useMemo(
    () => filterCompanies(ix, { q, sector, province, stage, market }),
    [ix, q, sector, province, stage, market],
  );
  const visibleNodes = useMemo(
    () => nodeMask(scene, new Set(filtered.map((c) => c.id)), ix, grants),
    [scene, filtered, ix, grants],
  );

  const selectedOrg = ix.org.get(sel ?? "");
  const selected = scene.indexOf.get(sel ?? "") ?? null;
  const related = useMemo(
    () => (selected === null ? null : relatedNodes(scene, selected, grants)),
    [scene, selected, grants],
  );
  const { thresholdCad } = meta;
  const visibleEdges = useMemo(
    () => edgeMask(scene, { selected, zoom, showGrants: grants, thresholdCad }),
    [scene, selected, zoom, grants, thresholdCad],
  );

  const select = useCallback(
    (id: string | null) => {
      update({ sel: id, rel: [] }, false);
      // Selecting an institution frames its documented relationships (a user-initiated move).
      const index = scene.indexOf.get(id ?? "");
      if (index === undefined || ix.org.get(id!)?.scope !== "contextual") return;
      const nodes = relatedNodes(scene, index, grants);
      if (nodes.length) run("frame", [index, ...nodes], index);
    },
    [update, run, scene, ix, grants],
  );
  const onNode = (index: number) => {
    const anchorSector = scene.anchorSector.get(index);
    if (!anchorSector) return select(scene.ids[index] ?? null);
    // Sector or subsector anchor: frame its companies rather than "selecting" a non-entity.
    const subsector = scene.anchorSubsector.get(index);
    const nodes = scene.ids.flatMap((id, i) => {
      const segment = ix.org.get(id)?.segment.value;
      const inside = subsector ? segment?.id === subsector : segment?.sectorId === anchorSector;
      return inside ? [i] : [];
    });
    run("frame", nodes);
  };
  const onEdges = (e: EdgeClickEvent) =>
    update({ rel: e.candidates.map((i) => scene.edges[i]!.id), sel: null }, false);
  // Lines from the URL that exist in the scene as drawn (a time filter can remove them).
  const picked = useMemo(
    () => state.rel.flatMap((id) => scene.edges.find((e) => e.id === id) ?? []),
    [state.rel, scene],
  );

  const frameRelated =
    selected !== null && related?.length ? () => run("frame", [selected, ...related]) : undefined;
  // Switching modes keeps everything in the URL; the newly shown view frames the selection.
  const switchMode = (next: Mode) => {
    if (next === mode) return;
    update({ mode: next }, false);
    // Each view reports its own zoom band once it has framed something; start from the overview.
    setZoom(ZoomLevel.Overview);
    if (next === "2d") return;
    // 3D's own close-up ("focus") lands very near; the selection with its relationships gives
    // context. A selection with no relationships in this lens gets the close-up.
    if (frameRelated) frameRelated();
    else run(selected === null ? "reset" : "focus");
  };

  const [barRef, barHeight] = useHeight();
  const panelOpen = !!selectedOrg || picked.length > 0;
  const panelRef = usePanelFocus(
    picked.length ? `rel:${picked.map((e) => e.id).join()}` : (selectedOrg?.id ?? null),
  );
  // Phones: the directory is an overlay, closed by default and closed again after a pick.
  const [mobileDirectory, setMobileDirectory] = useState(false);
  const directoryOpen = narrow ? mobileDirectory : state.directory;
  const directoryDocked = directoryOpen && !narrow;
  // A docked directory beside the table would list every company twice, so it keeps only the
  // search and filters. The phone overlay covers the list while open and stays complete.
  const filtersOnly = listMode && !narrow;
  /** The width the docked side panels take from the network, the list and the overlays. */
  const left = directoryDocked ? 336 : 0;
  const right = panelOpen && !narrow ? 416 : 0;
  // With both side panels open on a laptop, the strip beside the controls is too narrow for the
  // legend; it moves above the controls and uses the full middle width instead.
  const legendAbove = directoryDocked && panelOpen && !wide;

  const { label: lensLabel, summary } = LENSES.find((l) => l.id === lens)!;
  const drawnNow = drawnCounts(scene, visibleNodes, visibleEdges);
  let shows = "Grouped by technology classification.";
  if (lens !== "industry")
    shows = `${drawnNow.lines} relationships drawn${time ? ` (time filter: ${describeTimeFilter(time)})` : ""}.`;
  let origin = meta.isDemo ? " Fictional demonstration data." : "";
  if (meta.preview) origin = " Local preview of unverified drafts.";
  const description = `${lensLabel} view: ${filtered.length} companies and ${drawnNow.institutions} institutions. ${shows}${origin} Use the company directory to explore with a keyboard.`;

  const view = listMode ? "Company list" : `${lensLabel} view${mode === "2d" ? " (2D)" : ""}`;
  const title = `${selectedOrg ? `${selectedOrg.name}, ` : ""}${view} | CANDEF Explorer`;
  useEffect(() => {
    document.title = title;
  }, [title]);

  const tools = [
    { label: "Zoom in", icon: <Plus size={16} />, act: () => run("zoomIn") },
    { label: "Zoom out", icon: <Minus size={16} />, act: () => run("zoomOut") },
    {
      label: "Reset view",
      title: "Reset the camera view (filters are kept)",
      icon: <RotateCcw size={15} />,
      act: () => run("reset"),
    },
    {
      label: "Focus selection",
      title: "Frame in view: centre the camera on the selection",
      icon: <Maximize2 size={15} />,
      act: () => run("focus"),
      // What is selected may not be on this map: an investor in the Government view.
      hidden: selected === null,
    },
    {
      label: "Toggle labels",
      title: "Show or hide node labels",
      icon: <Tag size={15} />,
      act: () => setLabels((v) => !v),
      pressed: labels,
    },
  ];
  const Graph = mode === "2d" ? LazyGraphView2D : LazyGraphView;
  return (
    <Select.Provider value={select}>
      <div className={styles.explorer}>
        {!listMode && (
          <ErrorBoundary
            key={mode}
            resetKey={lens}
            fallback={null}
            onError={() => fail("The 3D view could not be loaded.")}
          >
            <Suspense
              fallback={
                <div className={`graph-host ${styles.graphLoading}`} role="status">
                  {`Loading the ${modeLabel} view…`}
                </div>
              }
            >
              <Graph
                {...drawn}
                nodeMask={visibleNodes}
                edgeMask={visibleEdges}
                selected={selected}
                related={related}
                insets={{
                  top: 64,
                  bottom: 56,
                  left,
                  right,
                  // On phones details cover the lower 58% (`.panel`) and a margin.
                  sheet: narrow && panelOpen ? 0.6 : 0,
                  controls: barHeight + 20,
                }}
                labels={labels}
                description={description}
                command={command}
                onNode={onNode}
                onEdges={onEdges}
                // Escape on the 2D map does nothing when nothing is open.
                onBackground={() => (mode === "3d" || sel || state.rel.length) && select(null)}
                onZoom={setZoom}
                onUnavailable={fail}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        <div ref={barRef} className={styles.lensBar} style={{ left: left + 16, right: right + 16 }}>
          <div role="tablist" aria-label="Network view" className={styles.lensTabs}>
            {LENSES.map((l) => (
              <button
                key={l.id}
                role="tab"
                aria-selected={lens === l.id}
                onClick={() => update({ lens: l.id, rel: [] })}
              >
                {l.label}
              </button>
            ))}
          </div>
          {/* The rest is about the drawn lines and the zoom, so it has no place beside the list. */}
          {!listMode && (
            <>
              <p className={styles.lensSummary}>
                {summary}
                {!sel && drawnLines(scene, zoom === ZoomLevel.Detail, thresholdCad)}
              </p>
              {extent && (
                <TimeControl
                  filter={time}
                  extent={extent}
                  onChange={(f) => update({ asof: f?.year ?? null, tmode: f?.mode ?? "began" })}
                />
              )}
              {time && scene.timeStats && (
                <p className={styles.timeStatus} role="status" data-derived="time filter summary">
                  {timeStatus(time, scene.timeStats)}
                </p>
              )}
              {lens === "contracts" && (
                <label className={styles.toggle}>
                  <input
                    type="checkbox"
                    checked={grants}
                    onChange={(e) => update({ grants: e.target.checked })}
                  />
                  Show grants and contributions
                </label>
              )}
            </>
          )}
        </div>

        {directoryOpen && (
          <Directory
            key={filtersOnly ? "filters" : "full"}
            filtersOnly={filtersOnly}
            companies={filtered}
            onSelect={(id) => {
              select(id);
              setMobileDirectory(false);
            }}
          />
        )}

        {panelOpen && (
          <aside
            ref={panelRef}
            tabIndex={-1}
            className={styles.panel}
            aria-label="Selection details"
          >
            {picked.length > 0 ? (
              <RelationshipPanel edges={picked} time={time} onClose={() => update({ rel: [] })} />
            ) : selectedOrg?.scope === "universe" ? (
              <CompanyCard
                key={selectedOrg.id}
                org={selectedOrg}
                onFocus={listMode ? undefined : () => run("focus")}
              />
            ) : (
              <InstitutionPanel
                key={selectedOrg!.id}
                org={selectedOrg!}
                lens={lens}
                onFrame={listMode ? undefined : frameRelated}
              />
            )}
          </aside>
        )}

        {!listMode && filtered.length === 0 && (
          <div className={styles.emptyGraph} role="status" style={{ left, right }}>
            {ix.companies.length === 0 ? (
              <>
                <p>
                  <strong>No companies are published yet.</strong> Records appear only after the
                  owner has verified them against their sources; nothing is shown before that.
                </p>
                <Link className={styles.secondary} to="/methodology">
                  Coverage and method
                </Link>
              </>
            ) : (
              <>
                <p>No companies match these filters.</p>
                <button className={styles.secondary} onClick={() => update(emptyFilters)}>
                  Clear filters
                </button>
              </>
            )}
          </div>
        )}

        {listMode && (
          <ListMode
            companies={filtered}
            reason={failed["2d"] ? "The network view could not be loaded." : null}
            networkLabel={modeLabel}
            left={left}
            right={right}
          />
        )}

        <div
          className={styles.controls}
          // Between two open panels it wraps rather than disappear under the directory.
          style={{
            right: right + 16,
            maxWidth: left ? `calc(100% - ${left + right + 32}px)` : undefined,
          }}
          role="toolbar"
          aria-label="View controls"
        >
          <button
            aria-label={`${directoryOpen ? "Hide" : "Show"} company directory${narrow ? " and filters" : ""}`}
            aria-pressed={directoryOpen}
            className={narrow ? styles.labelled : undefined}
            onClick={() =>
              narrow ? setMobileDirectory((v) => !v) : update({ directory: !state.directory })
            }
          >
            {/* On phones the filters live behind this button; a bare icon hid them (UX review 2). */}
            {narrow ? (
              <>
                <Search size={16} />
                <span>Filters</span>
              </>
            ) : (
              <PanelLeft size={16} />
            )}
          </button>
          {failed["2d"] ? (
            // A failed download stays failed until the page is loaded again.
            <button
              aria-label="Reload the page to try the network again"
              className={styles.labelled}
              onClick={() => window.location.reload()}
            >
              <Waypoints size={16} />
              <span>Reload</span>
            </button>
          ) : (
            <button
              aria-label={listMode ? `Show ${modeLabel} network` : "Show as list"}
              aria-pressed={listMode}
              className={styles.labelled}
              onClick={() => update({ view: listMode ? "graph" : "list" })}
            >
              {listMode ? <Waypoints size={16} /> : <List size={16} />}
              <span>{listMode ? modeLabel : "List"}</span>
            </button>
          )}
          {!listMode && (
            <>
              <div className={styles.modeSwitch} role="group" aria-label="Network dimensions">
                <button
                  aria-pressed={mode === "3d"}
                  disabled={!!failed["3d"]}
                  title="3D constellation (default)"
                  onClick={() => switchMode("3d")}
                >
                  3D
                </button>
                <button
                  aria-pressed={mode === "2d"}
                  title="Flat 2D map of the same network"
                  onClick={() => switchMode("2d")}
                >
                  2D
                </button>
              </div>
              {tools.map(
                ({ label, title = label, icon, act, pressed, hidden }) =>
                  !hidden && (
                    <button
                      key={label}
                      aria-label={label}
                      title={title}
                      aria-pressed={pressed}
                      onClick={act}
                    >
                      {icon}
                    </button>
                  ),
              )}
            </>
          )}
        </div>

        {!listMode && (
          <Legend
            lens={lens}
            style={{
              left: left + 16,
              // Beside the toolbar (290 px, and 76 px for the 3D/2D switch) or above it.
              right: right + 16 + (narrow || legendAbove ? 0 : 290 + 76),
              // The buttons take two rows between two panels on a small laptop.
              bottom: legendAbove ? (tight ? 104 : 64) : undefined,
            }}
          />
        )}
        {!listMode && failed["3d"] && (
          <p className={styles.modeNotice} role="status">
            {failed["3d"]} Showing the 2D map of the same network instead.
          </p>
        )}
        <p className="visually-hidden" aria-live="polite">
          {selectedOrg ? `Selected ${selectedOrg.name}.` : ""}
        </p>
      </div>
    </Select.Provider>
  );
}

/** With nothing selected: what the lines on screen are, and how to see more of them. */
function drawnLines({ lens, few }: LensScene, detail: boolean, thresholdCad: number) {
  if (lens === "industry") return "";
  if (lens === "capital") {
    if (few) return ". Each line joins an investor and a company it invested in.";
    return detail
      ? ". Zoomed in: individual investments shown."
      : ". Lines are investor-to-sector bundles; select an investor or zoom in for individual investments.";
  }
  let lines =
    "Lines are body-to-sector bundles; select a body or zoom in for individual contracts and grants";
  if (detail) lines = "Zoomed in: individual relationships shown";
  if (few) lines = "Each line joins a body and a company";
  return `. ${lines}. Contracts under CA$${(thresholdCad / 1000).toFixed(0)}K are listed in dossiers, not drawn.`;
}

/** Mark, meaning and the views it appears in. */
const LEGEND: [mark: string | undefined, label: string, ...Lens[]][] = [
  [styles.dotCompany, "Company", "capital", "contracts", "industry"],
  [styles.dotInvestor, "Investor", "capital"],
  [styles.dotGov, "Government body", "contracts"],
  [styles.lineProcurement, "Procurement contract", "contracts"],
  [styles.lineGrant, "Grant or contribution", "contracts"],
  [styles.lineSolid, "Official or first-party source", "capital", "contracts"],
  [styles.lineDashed, "Independent reporting only", "capital", "contracts"],
];

const Legend = ({ lens, style }: { lens: Lens; style: CSSProperties }) => (
  <div className={styles.legend} style={style}>
    {LEGEND.filter(([, , ...lenses]) => lenses.includes(lens)).map(([mark, label]) => (
      <span key={label}>
        <i className={mark} />
        {` ${label}`}
      </span>
    ))}
    <span className="muted">Position reflects technology classification only.</span>
  </div>
);
