/**
 * What the app passes to the network renderers (3D ExplorerScene, 2D NetworkCanvas2D) and gets back.
 *
 * - The engines know nothing about companies, rounds or evidence. They render indexed nodes and
 *   edges that the app has already resolved.
 * - Inputs are typed arrays so 3,000+ nodes / 15,000+ edges stay cheap to pass.
 */

/** Visual node categories. Shapes/colors are engine concerns (see docs/DESIGN.md §2). */
export const NodeKind = {
  Company: 0,
  Investor: 1,
  Counterparty: 2,
  OtherInstitution: 3,
  /** Sector anchor: target for Capital-overview bundles; labelled, not a company. */
  Anchor: 4,
} as const;
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

export const EdgeKind = {
  Capital: 0,
  Agreement: 1,
  /** Aggregated investor→sector-anchor bundle (Capital overview). */
  Bundle: 2,
} as const;
export type EdgeKind = (typeof EdgeKind)[keyof typeof EdgeKind];

/**
 * Relationship family: drives edge colour only (geometry comes from EdgeKind). Grants are a
 * separate family from procurement so a grant never reads as a paying customer (P-16).
 */
export const EdgeFamily = { capital: 0, procurement: 1, grant: 2, lineage: 3 } as const;

export const EdgeStyle = {
  /** Every underlying record has primary / first-party evidence. */
  Solid: 0,
  /** At least one underlying record relies on independent reporting only. */
  Dashed: 1,
} as const;

/** Every array has one entry per node (`count`), except `positions`. */
interface NodeBuffer {
  count: number;
  /** Stable opaque IDs. Used to preserve state across setData calls. */
  ids: readonly string[];
  labels: readonly string[];
  /** NodeKind. */
  kinds: Uint8Array;
  /** World positions, xyz interleaved. Precomputed by the app; the engines never lay out. */
  positions: Float32Array;
  /**
   * Relative prominence (default 1; typical range 0.5–3), used for node size and label priority
   * (e.g., number of documented relationships). Never encodes unverified data — the app decides
   * what it represents.
   */
  weights?: Float32Array;
  /** 1 = label only at Region/Detail zoom (e.g. subsectors). */
  labelDetailOnly?: Uint8Array;
}

/**
 * Visual edges. The app has already aggregated parallel records per node pair;
 * one visual edge may stand for many records (`weight`).
 */
interface EdgeBuffer {
  count: number;
  /** Node indices into the NodeBuffer. */
  source: Uint32Array;
  target: Uint32Array;
  /** EdgeKind. */
  kinds: Uint8Array;
  /** EdgeStyle. */
  styles: Uint8Array;
  /** Number of underlying records (≥1). Influences line weight/opacity. */
  weight: Uint16Array;
  /** EdgeFamily; when absent, Agreement edges are Procurement, others Capital. */
  families?: Uint8Array;
}

export interface SceneData {
  nodes: NodeBuffer;
  edges: EdgeBuffer;
}

export function edgeFamily({ families, kinds }: EdgeBuffer, e: number): number {
  const byKind = kinds[e] === EdgeKind.Agreement ? EdgeFamily.procurement : EdgeFamily.capital;
  return families?.[e] ?? byKind;
}

export interface SceneOptions {
  /** Default: matchMedia('(prefers-reduced-motion: reduce)'). When true, nothing is animated. */
  reducedMotion?: boolean;
  /** Maximum simultaneously visible node labels. */
  labelBudget: number;
}

/** CSS pixels of the canvas covered by app overlays (side panels, header). Framing and labels avoid them. */
export interface ViewportInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
  /**
   * On phones: the part of the height (0 to 1) that the open details cover from the bottom, and how
   * far down the controls reach (pixels). Opening them does not move the map; it only leaves less
   * room for what is framed from then on.
   */
  sheet?: number;
  controls?: number;
}

/** Coarse camera distance band, for progressive disclosure decided by the app. */
export const ZoomLevel = {
  Overview: 0,
  Region: 1,
  Detail: 2,
} as const;
export type ZoomLevel = (typeof ZoomLevel)[keyof typeof ZoomLevel];

export interface EdgeClickEvent {
  /** Edge indices within tolerance, nearest first (depth-aware). length > 1 ⇒ the app shows a chooser. */
  candidates: number[];
}

export interface SceneEventMap {
  nodeClick: { index: number };
  edgeClick: EdgeClickEvent;
  /** Click on empty space (no node/edge within tolerance). */
  backgroundClick: Record<string, never>;
  hover: { index: number | null };
  /** Highlighted (selected + related) nodes that are visible but could not be labelled. */
  labelOverflow: { unlabelledRelated: number };
  contextLost: Record<string, never>;
  contextRestored: Record<string, never>;
  /** Emitted when the zoom level band changes (with hysteresis), not on every camera move. */
  viewChange: { level: ZoomLevel };
}

/** Diagnostics for tests and measurements. */
export interface SceneStats {
  /** Total frames actually rendered since construction. */
  framesRendered: number;
  /** performance.now() of the most recent rendered frame, or null. */
  lastRenderAt: number | null;
  visibleEdges: number;
  visibleLabels: number;
}
