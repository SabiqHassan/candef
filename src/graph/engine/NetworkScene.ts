import { placeLabels, type LabelCandidate, type Rect } from "./labels";
import { RenderScheduler } from "./scheduler";
import {
  ZoomLevel,
  type SceneData,
  type SceneEventMap,
  type SceneOptions,
  type SceneStats,
  type ViewportInsets,
} from "./types";

/** Pointer snap radius for nodes (CSS pixels): distant nodes are only a few pixels wide. */
export const NODE_SNAP_PX = 12;
/** How far from a line a click still counts as on it (CSS pixels). */
export const EDGE_PICK_PX = 6;
/** A press that moves this far is a drag, not a click (CSS pixels). */
export const DRAG_PX = 5;
/** The least height worth framing in (CSS pixels). */
const MIN_ROOM = 44;
/** Height of a name, and the space its width needs on top of the text itself. */
const NAME_HEIGHT = 20;
const NAME_PADDING = 8;

export const EMPTY_SCENE: SceneData = {
  nodes: { count: 0, ids: [], labels: [], kinds: new Uint8Array(), positions: new Float32Array() },
  edges: {
    count: 0,
    source: new Uint32Array(),
    target: new Uint32Array(),
    kinds: new Uint8Array(),
    styles: new Uint8Array(),
    weight: new Uint16Array(),
  },
};

/** Zoom at which each band starts, and the slightly lower zoom at which it ends, so it cannot flicker. */
interface ZoomBands {
  regionIn: number;
  regionOut: number;
  detailIn: number;
  detailOut: number;
}
interface Animation {
  start: number;
  ms: number;
  /** Shows the state at an eased progress from 0 to 1. */
  step: (k: number) => void;
}

const sameMask = (a: Uint8Array | null, b: Uint8Array | null) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));

/** A private copy, so that later edits by the caller change nothing here. */
function copyMask(mask: Uint8Array | null, count: number): Uint8Array | null {
  if (mask && mask.length !== count) throw new RangeError("Mask length must match the data");
  return mask && mask.slice();
}

/**
 * What the 3D scene and the 2D map share: the data and its masks, the selection, drawing on demand,
 * choosing which names to show, and the calls and events the page uses.
 *
 * The 2D map loads this file, so it must never import three.js. No React, and no DOM outside the
 * host element.
 */
export abstract class NetworkScene {
  protected data = EMPTY_SCENE;
  /** Where nodes are drawn now, xyz per node; behind the data's positions while nodes glide. */
  protected positions: Float32Array = new Float32Array();
  protected readonly glideMs: number = 300;
  protected mask: Uint8Array | null = null;
  protected edgeMask: Uint8Array | null = null;
  protected selected: number | null = null;
  protected related = new Set<number>();
  protected hovered: number | null = null;
  protected labelsEnabled = true;
  /** Width of each node's name in CSS pixels. */
  protected labelWidths: number[] = [];
  protected level: ZoomLevel | null = ZoomLevel.Overview;
  /** Nodes gliding to new positions, and the camera moving to a new view. */
  private readonly animations = new Map<"nodes" | "camera", Animation>();
  /** The data, a mask, the selection or a position changed since the last frame. */
  protected stale = true;

  protected width = 1;
  protected height = 1;
  protected insets: ViewportInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  /** The part of the canvas that no panel or toolbar covers. */
  protected view: Rect = { x: 0, y: 0, width: 1, height: 1 };
  /** Where the camera's own middle is drawn; the middle of `view`, except beside a phone's details. */
  protected centre: [x: number, y: number] = [0, 0];
  protected readonly pixelRatio = Math.min(window.devicePixelRatio, 2);
  protected readonly reduced: boolean;
  private readonly labelBudget: number;
  /**
   * What was last framed beside a phone's details, to frame it again when they close or the phone is
   * turned. Null once the visitor moves the map, and while no details are open.
   */
  private framed: { again: (nodes: number[]) => void; nodes: number[] } | null = null;

  protected stats: SceneStats = {
    framesRendered: 0,
    lastRenderAt: null,
    visibleEdges: 0,
    visibleLabels: 0,
  };
  private overflow = -1;
  private readonly bus = new EventTarget();
  protected readonly scheduler = new RenderScheduler(
    (cb) => requestAnimationFrame(cb),
    (id) => cancelAnimationFrame(id),
    (time) => this.frame(time),
  );
  /** Aborted on dispose: removes every listener. */
  private readonly disposal = new AbortController();
  private readonly observer = new ResizeObserver(() => this.resize());

  /** `surface` receives the pointer: its cursor changes and pointer coordinates are relative to it. */
  constructor(
    private readonly host: HTMLElement,
    protected readonly canvas: HTMLCanvasElement,
    private readonly surface: HTMLElement,
    private readonly labelFont: string,
    options: SceneOptions,
  ) {
    this.reduced =
      options.reducedMotion ?? window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.labelBudget = options.labelBudget;
    canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:none";
    canvas.setAttribute("role", "img");
    host.appendChild(canvas);
  }
  protected listen(target: HTMLElement, handlers: Record<string, (event: never) => void>): void {
    const { signal } = this.disposal;
    for (const [type, handler] of Object.entries(handlers))
      target.addEventListener(type, handler as EventListener, { signal });
  }
  /** The last step of a subclass's constructor: follows the host's size and draws. */
  protected start(): void {
    this.observer.observe(this.host);
    this.resize();
    void document.fonts.ready.then(() => {
      this.measureLabels();
      this.invalidate();
    });
  }

  /** Draws one frame. Returns true while the picture keeps moving without an animation. */
  protected abstract draw(time: number): boolean;
  /** Fits the drawing buffer to the new `width` and `height`. */
  protected abstract resizeCanvas(): void;

  /** Fits all visible nodes into the uncovered part of the canvas. */
  abstract resetCamera(): void;
  /** Fits the given nodes into the uncovered part of the canvas. Nothing visible = no-op. */
  abstract frameNodes(indices: Uint32Array): void;
  abstract focusNode(index: number): void;
  /** More than 1 zooms in. */
  abstract zoomBy(factor: number): void;

  on<K extends keyof SceneEventMap>(event: K, cb: (e: SceneEventMap[K]) => void): () => void {
    const listener = (e: Event) => cb((e as CustomEvent<SceneEventMap[K]>).detail);
    this.bus.addEventListener(event, listener);
    return () => this.bus.removeEventListener(event, listener);
  }
  protected emit<K extends keyof SceneEventMap>(event: K, detail: SceneEventMap[K]): void {
    this.bus.dispatchEvent(new CustomEvent(event, { detail }));
  }

  /** Asks for a new frame; `stale` when more than the camera or the hover changed. */
  protected invalidate(stale = false): void {
    this.stale ||= stale;
    this.scheduler.invalidate();
  }
  private frame(time: number): boolean {
    for (const [what, { start, ms, step }] of this.animations) {
      const t = Math.min(1, (time - start) / ms);
      if (t === 1) this.animations.delete(what);
      step(t * t * (3 - 2 * t));
    }
    const moving = this.draw(time);
    this.stale = false;
    this.stats.framesRendered++;
    this.stats.lastRenderAt = performance.now();
    return moving || this.animations.size > 0;
  }
  protected animate(what: "nodes" | "camera", ms: number, step: Animation["step"]): void {
    this.animations.set(what, { start: performance.now(), ms, step });
  }
  protected animates(what: "nodes" | "camera"): boolean {
    return this.animations.has(what);
  }
  protected readonly stopCamera = () => this.animations.delete("camera");
  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.updateView();
    this.resizeCanvas();
    this.frameAgain();
    this.invalidate();
  }

  /** Every framing ends with this. */
  protected remember(again: (nodes: number[]) => void, nodes: Iterable<number> = []): void {
    this.framed = this.insets.sheet ? { again, nodes: [...nodes] } : null;
  }
  /** Every other camera move ends with this; a mere press on the map does not. */
  protected readonly forget = () => void (this.framed = null);
  private frameAgain(): void {
    this.framed?.again(this.framed.nodes);
  }
  /** From `centre` to the middle of the uncovered part, in CSS pixels. */
  protected offCentre(): [x: number, y: number] {
    const { x, y, width, height } = this.view;
    return [x + width / 2 - this.centre[0], y + height / 2 - this.centre[1]];
  }
  private updateView(): void {
    const { left, top, right, bottom, sheet = 0, controls = 0 } = this.insets;
    const x = Math.min(left, this.width - 1);
    const y = Math.min(top, this.height - 1);
    const width = Math.max(1, this.width - x - right);
    const height = Math.max(1, this.height - y - bottom);
    this.view = { x, y, width, height };
    this.centre = [x + width / 2, y + height / 2];
    if (!sheet) return;
    const end = this.height * (1 - sheet);
    // A phone on its side has no room below the controls: there the map goes behind them.
    const start = end - controls < MIN_ROOM ? Math.min(y, end - 1) : Math.max(y, controls);
    this.view = { x, y: start, width, height: end - start };
  }

  /**
   * Replaces the data. Nodes whose ids persist keep their visibility, selection and hover, and glide
   * to their new positions. Edges have no stable ids, so every edge is shown again.
   */
  setData(data: SceneData): void {
    const { ids, positions: to } = data.nodes;
    const before = new Map(this.data.nodes.ids.map((id, i) => [id, i]));
    const from = to.slice();
    const mask = new Uint8Array(ids.length).fill(1);
    const now = new Map<number, number>();
    ids.forEach((id, i) => {
      const was = before.get(id);
      if (was === undefined) return;
      now.set(was, i);
      from.set(this.positions.subarray(was * 3, was * 3 + 3), i * 3);
      if (this.mask) mask[i] = this.mask[was]!;
    });
    const keep = (was: number | null) => (was === null ? null : (now.get(was) ?? null));
    this.selected = keep(this.selected);
    this.hovered = keep(this.hovered);
    this.related = new Set([...this.related].map(keep).filter((i) => i !== null));
    if (this.framed?.nodes.length) {
      const nodes = this.framed.nodes.map(keep).filter((i) => i !== null);
      this.framed = nodes.length ? { ...this.framed, nodes } : null;
    }
    this.mask = this.mask && mask;
    this.edgeMask = null;
    this.data = data;
    this.positions = to;
    this.animations.delete("nodes");
    if (!this.reduced && from.some((v, i) => v !== to[i])) {
      this.positions = from;
      this.animate("nodes", this.glideMs, (k) => {
        this.positions = to.map((v, i) => from[i]! + (v - from[i]!) * k);
        this.stale = true;
      });
    }
    this.measureLabels();
    this.invalidate(true);
  }
  /** 1 = visible, 0 = filtered out, per node; null = all. Edges hide when either end is hidden. */
  setVisibility(mask: Uint8Array | null): void {
    if (sameMask(mask, this.mask)) return;
    this.mask = copyMask(mask, this.data.nodes.count);
    if (this.hovered !== null && !this.isVisible(this.hovered)) this.setHover(null);
    this.invalidate(true);
  }
  /**
   * Per-edge visibility, combined with node visibility; null = all. Lets the app switch cheaply
   * between overview bundles and individual relationships without setData.
   */
  setEdgeVisibility(mask: Uint8Array | null): void {
    if (sameMask(mask, this.edgeMask)) return;
    this.edgeMask = copyMask(mask, this.data.edges.count);
    this.invalidate(true);
  }
  /**
   * Related nodes stay at full intensity and all others dim; edges between the selected node and
   * related nodes are emphasized. (null, null) clears.
   */
  setHighlight(selected: number | null, related: Uint32Array | null): void {
    if (selected !== null && selected >= this.data.nodes.count)
      throw new RangeError("Invalid selected node");
    const next = new Set(related);
    if (
      selected === this.selected &&
      next.size === this.related.size &&
      [...next].every((i) => this.related.has(i))
    )
      return;
    this.selected = selected;
    this.related = next;
    this.invalidate(true);
  }
  setViewportInsets(insets: ViewportInsets): void {
    const closed = this.insets.sheet && !insets.sheet;
    this.insets = insets;
    this.updateView();
    // Opening details leaves the map where it is, under the visitor's finger; closing them gives
    // what was framed beside them the whole map.
    if (closed) {
      // Turning a phone or tablet can close them: the new size counts, not the one before.
      this.resize();
      this.frameAgain();
    }
    this.invalidate();
  }
  setLabelsEnabled(enabled: boolean): void {
    if (this.labelsEnabled === enabled) return;
    this.labelsEnabled = enabled;
    this.invalidate();
  }
  /** Text summary of the picture for assistive technology. */
  setDescription(text: string): void {
    this.canvas.setAttribute("aria-label", text);
  }
  getStats(): SceneStats {
    return { ...this.stats };
  }
  dispose(): void {
    this.scheduler.suspend();
    this.observer.disconnect();
    this.disposal.abort();
    this.canvas.remove();
  }

  protected isVisible(i: number): boolean {
    return i < this.data.nodes.count && (!this.mask || !!this.mask[i]);
  }
  protected visibleNodes(among: Iterable<number> = this.data.nodes.ids.keys()): number[] {
    return [...among].filter((i) => this.isVisible(i));
  }
  protected edgeVisible(e: number): boolean {
    const { source, target } = this.data.edges;
    return (
      (!this.edgeMask || !!this.edgeMask[e]) &&
      this.isVisible(source[e]!) &&
      this.isVisible(target[e]!)
    );
  }
  /** Tells the app when the zoom band changes. */
  protected reportZoom(zoom: number, bands: ZoomBands): void {
    const { Overview, Region, Detail } = ZoomLevel;
    const zoomedOut = (this.level ?? Overview) === Overview;
    let level: ZoomLevel = Overview;
    if (zoom >= (zoomedOut ? bands.regionIn : bands.regionOut)) level = Region;
    if (zoom >= (this.level === Detail ? bands.detailOut : bands.detailIn)) level = Detail;
    if (level === this.level) return;
    this.level = level;
    this.emit("viewChange", { level });
  }

  /** Measures every name once per data or font change, never per frame. */
  private measureLabels(): void {
    const context = document.createElement("canvas").getContext("2d")!;
    context.font = this.labelFont;
    this.labelWidths = this.data.nodes.labels.map((t) => Math.ceil(context.measureText(t).width));
  }
  /**
   * The names to show in this frame and where: the selected node's first, then the hovered one's,
   * then related ones, then the rest by `rankOfKind`; within a rank, more connected nodes first.
   * `spot` gives a node's screen position and the gap to its name, or null to leave the name out.
   * `reserved` areas are kept free.
   */
  protected placeNames(
    rankOfKind: (kind: number) => number,
    spot: (i: number, rank: number) => { x: number; y: number; gap: number } | null,
    reserved?: Rect[],
  ): LabelCandidate[] {
    const { nodes, edges } = this.data;
    /** Records between the selection and each of its neighbours. */
    const records = new Map<number, number>();
    if (this.selected !== null)
      for (let e = 0; e < edges.count; e++) {
        const ends = [edges.source[e]!, edges.target[e]!];
        if (!ends.includes(this.selected) || !this.edgeVisible(e)) continue;
        const neighbour = ends[0] === this.selected ? ends[1]! : ends[0]!;
        records.set(neighbour, (records.get(neighbour) ?? 0) + edges.weight[e]!);
      }
    const candidates: LabelCandidate[] = [];
    for (let i = 0; i < nodes.count; i++) {
      if (!this.isVisible(i)) continue;
      const isRelated = this.related.has(i);
      let priority = rankOfKind(nodes.kinds[i]!);
      if (isRelated) priority = 2;
      if (i === this.hovered) priority = 1;
      if (i === this.selected) priority = 0;
      const at = spot(i, priority);
      if (!at) continue;
      const textWidth = this.labelWidths[i]! + NAME_PADDING;
      candidates.push({
        index: i,
        x: at.x + at.gap,
        // Near the right edge (or when crowded) the name may sit left of its node instead.
        altX: at.x - at.gap - textWidth,
        y: at.y - NAME_HEIGHT / 2,
        width: textWidth,
        height: NAME_HEIGHT,
        priority,
        weight: records.get(i) || nodes.weights?.[i] || 1,
        related: isRelated || i === this.selected,
      });
    }
    const budget = this.labelsEnabled ? this.labelBudget : 0;
    const { labels, overflow } = placeLabels(candidates, budget, this.view, reserved);
    this.stats.visibleLabels = labels.length;
    if (this.overflow !== overflow) {
      this.overflow = overflow;
      this.emit("labelOverflow", { unlabelledRelated: overflow });
    }
    return labels;
  }

  /** Where a pointer event is, in CSS pixels from the surface's top left corner. */
  protected local(event: MouseEvent): { x: number; y: number } {
    const rect = this.surface.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  protected setHover(index: number | null): void {
    if (index === this.hovered) return;
    this.hovered = index;
    this.surface.style.cursor = index === null ? "grab" : "pointer";
    this.invalidate();
    this.emit("hover", { index });
  }
  /** A click that hit no node: on the given lines, or on empty space. */
  protected clickEdges(candidates: number[]): void {
    if (candidates.length) this.emit("edgeClick", { candidates });
    else this.emit("backgroundClick", {});
  }
}
