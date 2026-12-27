/**
 * The network as a flat map (Canvas 2D, no WebGL). Shares everything but drawing, camera and
 * picking with the 3D scene (../engine/NetworkScene.ts).
 *
 * Positions arrive in `SceneData.nodes.positions` (x, y; z is ignored), computed by layout2d.ts.
 * The map context (sector discs, subsector captions) only adds orientation; it never adds data.
 */
import { fits, inside, type LabelCandidate, type Rect } from "../engine/labels";
import { edgeCandidates, type ProjectedSegment } from "../engine/math";
import { DRAG_PX, EDGE_PICK_PX, NetworkScene, NODE_SNAP_PX } from "../engine/NetworkScene";
import {
  EdgeKind,
  edgeFamily,
  EdgeStyle,
  NodeKind,
  ZoomLevel,
  type SceneData,
  type SceneOptions,
} from "../engine/types";
import {
  CAPTION_PX,
  DOT_R,
  LABEL_GAP,
  ROW_H,
  type Layout2D,
  type Region,
  type Vec2,
} from "./layout2d";

export interface MapContext extends Pick<
  Layout2D,
  "sectors" | "subsectors" | "membership" | "hub"
> {
  /** Caption for the hub, or null to leave it unlabelled. */
  hubLabel: string | null;
}

/** World point at the centre of the uncovered area, and CSS pixels per world unit. */
interface Camera {
  cx: number;
  cy: number;
  scale: number;
}
/** x and y of a line's start, of its control point and of its end. Flat, as every frame reads it. */
type Path = [number, number, number, number, number, number];
/** Edges that look the same: one stroke draws them all. */
interface EdgeBatch {
  edges: number[];
  alpha: number;
  width: number;
  family: number;
  dashed: boolean;
}
/** A caption on screen. `anchor`: id of the node a click selects; `home`: its place in `homes`. */
interface CaptionHit extends Rect {
  anchor?: string;
  home?: [axis: 0 | 1, region: number];
}

const FONT_FAMILY = '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif';
const LABEL_FONT = `12px ${FONT_FAMILY}`;
const LABEL_FONT_STRONG = `500 ${LABEL_FONT}`;
const SECTOR_CAPTION = { font: `600 13px ${FONT_FAMILY}`, height: 20, halo: 4 };
const SMALL_CAPTION = { font: `500 ${CAPTION_PX}px ${FONT_FAMILY}`, height: 18, halo: 3 };
/** Names become readable around scale 0.75 (boxes are sized for 1). */
const ZOOM_BANDS = { regionIn: 0.44, regionOut: 0.38, detailIn: 0.72, detailOut: 0.62 };
/** Company names and subsector captions are offered from this scale; institutions always are. */
const COMPANY_LABEL_SCALE = 0.42;
/** Up to this many visible companies (after search or filters), every name is offered. */
const SMALL_SET = 40;
/**
 * Faint background lines are curved (bundled through sector gates) while at most this many lines
 * are drawn; beyond it they are straight, which the browser rasterises several times faster
 * (measured at 3,000 companies: 60 fps straight, 20-30 fps curved). Highlighted lines always curve.
 */
const FAINT_CURVE_LIMIT = 2500;
/** Up to this many lines, one that only crosses the screen is drawn too, however far zoomed in. */
const CROSSING_LIMIT = 300;
/** A curved line is picked as this many straight pieces. */
const CURVE_PICK_STEPS = 12;
const CAMERA_TWEEN_MS = 420;
/** Fingers and the mouse wobble: a press pans from here on, but only `DRAG_PX` rules out a click. */
const PAN_PX = 4;
/** Institution names carry a light tint of their entity colour (shape and colour still lead). */
const NAME_COLORS = ["#d3dee8", "#dfd5bd", "#b9d6cb", "#cbc7d6"];
const STRONG_NAME = "#eef4f9";
const INK = "#080c10";
/** CSS colour tokens by node kind and by edge family, each with the colour to use when it is missing. */
const NODE_TOKENS = [
  ["company", "#a9c7e0"],
  ["investor", "#cdbe9c"],
  ["government", "#86b3a3"],
  ["institution", "#a49fb3"],
] as const;
const EDGE_TOKENS = [
  ["edge-capital", "#99b3c4"],
  ["edge-procurement", "#7bb39a"],
  ["edge-grant", "#c4a661"],
  ["edge-lineage", "#a0a6ab"],
] as const;
/** Outlines by node kind, for radius 1; companies are circles. */
const SHAPES: Record<number, Vec2[]> = {
  [NodeKind.Investor]: [
    [0, -1.25],
    [1.05, 0],
    [0, 1.25],
    [-1.05, 0],
  ],
  [NodeKind.Counterparty]: [
    [-0.9, -0.9],
    [0.9, -0.9],
    [0.9, 0.9],
    [-0.9, 0.9],
  ],
  [NodeKind.OtherInstitution]: [
    [0, -1.15],
    [1.1, 0.85],
    [-1.1, 0.85],
  ],
};
/** Arrow keys: which way the map's centre moves. */
const PAN_KEYS: Record<string, Vec2> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
/** CSS pixels per wheel unit, by WheelEvent.deltaMode: pixels, lines, pages. */
const WHEEL_PX = [1, 16, 400];

/** `hex` is #rrggbb. */
function rgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
}
/** The point `distance` away from the centre of a sector, in the direction of (x, y). */
function gate(sector: Region, [x, y]: Vec2, distance: number): Vec2 {
  const d = Math.hypot(x - sector.x, y - sector.y) || 1;
  return [sector.x + ((x - sector.x) / d) * distance, sector.y + ((y - sector.y) / d) * distance];
}

export class NetworkCanvas2D extends NetworkScene {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly colors;
  private context: MapContext = {
    sectors: [],
    subsectors: [],
    membership: new Map(),
    hub: { rx: 0, ry: 0 },
    hubLabel: null,
  };
  // The first frame always reports the band, so a new renderer never leaves the page believing in
  // the band of the previous one (for example after the list, or a mode change).
  protected override level: ZoomLevel | null = null;
  /** Per node: [sector, subsector] index of a company, [-1, -1] otherwise. */
  private homes: Vec2[] = [];
  /** Per edge, in world units. */
  private paths: Path[] = [];
  private batches: EdgeBatch[] = [];
  private cam: Camera = { cx: 0, cy: 0, scale: 0.3 };
  /** Where the camera is or, during an animation, where it is going. */
  private goal = this.cam;
  private overviewScale = 0.3;
  private names: LabelCandidate[] = [];
  private captions: CaptionHit[] = [];
  /** The pressed pointers, where they are now. */
  private pointers = new Map<number, { x: number; y: number }>();
  /** Where the pointers and the camera were when this drag or pinch began. */
  private gesture: { cam: Camera; x: number; y: number; spread: number; moved: number } | null =
    null;

  constructor(host: HTMLElement, options: SceneOptions) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is unavailable.");
    super(host, canvas, canvas, LABEL_FONT, options);
    this.ctx = ctx;
    const style = getComputedStyle(document.documentElement);
    const token = ([name, fallback]: readonly [string, string]) =>
      style.getPropertyValue(`--${name}`).trim() || fallback;
    this.colors = {
      node: NODE_TOKENS.map(token),
      edge: EDGE_TOKENS.map(token),
      text2: token(["text-2", "#a7b4c1"]),
      muted: token(["text-muted", "#8391a0"]),
      accent: token(["accent", "#8fc3ea"]),
    };
    canvas.style.outlineOffset = "-2px";
    canvas.style.cursor = "grab";
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-roledescription", "network map");
    this.listen(canvas, {
      pointerdown: this.pointerDown,
      pointermove: this.pointerMove,
      pointerup: this.pointerUp,
      pointercancel: this.pointerCancel,
      pointerleave: () => this.gesture || this.setHover(null),
      wheel: this.wheel,
      dblclick: this.doubleClick,
      keydown: this.keyDown,
    });
    // A hovered node's lines look different.
    this.on("hover", () => (this.stale = true));
    this.start();
  }

  /** Sector discs and captions, and which companies belong to them. */
  setContext(context: MapContext): void {
    this.context = context;
    this.invalidate(true);
  }
  override setData(data: SceneData): void {
    const first = this.data.nodes.count === 0;
    super.setData(data);
    if (first) this.showAll(false);
  }
  override setHighlight(selected: number | null, related: Uint32Array | null): void {
    const changed = selected !== this.selected;
    super.setHighlight(selected, related);
    if (!changed || selected === null || !this.isVisible(selected)) return;
    // A new selection is never left off-screen: pan to it (same zoom). Nothing moves otherwise.
    const [cx, cy] = this.at(selected);
    const [x, y] = this.toScreen(cx, cy, this.goal);
    const { x: left, y: top, width, height } = this.view;
    const comfortable = { x: left + 30, y: top + 20, width: width - 190, height: height - 40 };
    if (!inside(x, y, comfortable)) this.panTo(selected);
  }
  private panTo(index: number): void {
    const [x, cy] = this.at(index);
    this.show({ ...this.goal, cx: x + 60 / this.goal.scale, cy });
    this.remember(([i]) => this.panTo(i!), [index]);
  }
  override setDescription(text: string): void {
    super.setDescription(
      `${text} Network map: arrow keys pan, plus and minus zoom, 0 resets the view.`,
    );
  }

  // ---- Camera -------------------------------------------------------------------------------

  private at(i: number): Vec2 {
    return [this.positions[i * 3]!, this.positions[i * 3 + 1]!];
  }
  private toScreen(x: number, y: number, { cx, cy, scale } = this.cam): Vec2 {
    const [midX, midY] = this.centre;
    return [(x - cx) * scale + midX, (y - cy) * scale + midY];
  }
  private toWorld(x: number, y: number, { cx, cy, scale } = this.cam): Vec2 {
    const [midX, midY] = this.centre;
    return [(x - midX) / scale + cx, (y - midY) / scale + cy];
  }
  private clampScale(scale: number): number {
    const max = Math.max(2.4, this.overviewScale * 4);
    // A framing beside a phone's details can be smaller: zooming out never zooms in from there.
    const min = Math.min(this.overviewScale * 0.5, this.goal.scale);
    return Math.min(max, Math.max(min, scale));
  }
  /** The camera that shows what `from` shows at one screen point at another one, at `scale`. */
  private carry(from: Camera, x: number, y: number, toX: number, toY: number, scale: number) {
    const [wx, wy] = this.toWorld(x, y, from);
    const [cx, cy] = this.toWorld(toX, toY, { cx: 0, cy: 0, scale });
    return { cx: wx - cx, cy: wy - cy, scale };
  }
  private moveTo(to: Camera, animate = true): void {
    const from = this.cam;
    this.forget();
    this.goal = to;
    if (animate && !this.reduced)
      this.animate("camera", CAMERA_TWEEN_MS, (k) => {
        const mix = (a: number, b: number) => a + (b - a) * k;
        this.cam = {
          cx: mix(from.cx, to.cx),
          cy: mix(from.cy, to.cy),
          scale: Math.exp(mix(Math.log(from.scale), Math.log(to.scale))),
        };
      });
    else this.holdAt(to);
    this.invalidate();
  }
  /** Moves to where the middle of `to` is in the middle of the uncovered part of the canvas. */
  private show({ cx, cy, scale }: Camera, animate = true): void {
    const [dx, dy] = this.offCentre();
    this.moveTo({ cx: cx - dx / scale, cy: cy - dy / scale, scale }, animate);
  }
  /** Shows this view at once; ends any camera animation. */
  private holdAt(cam: Camera): void {
    this.stopCamera();
    this.cam = this.goal = cam;
  }
  /**
   * The camera that fits the given nodes with their names, and the given discs with their captions;
   * null when there is nothing to fit.
   */
  private fit(nodes: number[], discs: Region[], maxScale: number): Camera | null {
    const boxes = nodes
      .filter((i) => this.data.nodes.kinds[i] !== NodeKind.Anchor)
      .map((i) => {
        const [x, y] = this.at(i);
        return [x - 8, y - 12, x + 12 + this.labelWidths[i]!, y + 12] as const;
      });
    boxes.push(...discs.map(({ x, y, r }) => [x - r, y - r - 34, x + r, y + r] as const));
    if (!boxes.length) return null;
    const minX = Math.min(...boxes.map((b) => b[0]));
    const minY = Math.min(...boxes.map((b) => b[1]));
    const maxX = Math.max(...boxes.map((b) => b[2]));
    const maxY = Math.max(...boxes.map((b) => b[3]));
    const scale = Math.min(
      maxScale,
      (this.view.width * 0.9) / Math.max(1, maxX - minX),
      (this.view.height * 0.9) / Math.max(1, maxY - minY),
    );
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, scale };
  }
  private showAll(animate: boolean): void {
    const discs = this.context.sectors.filter((s) => {
      const anchor = this.data.nodes.ids.indexOf(`anchor:${s.id}`);
      return anchor === -1 || this.isVisible(anchor);
    });
    const to = this.fit(this.visibleNodes(), discs, 3);
    if (!to) return;
    this.overviewScale = to.scale;
    this.show(to, animate);
    this.remember(() => this.showAll(true));
  }
  resetCamera(): void {
    this.showAll(true);
  }
  frameNodes(indices: Uint32Array): void {
    // A small group is framed at reading size, never blown up past it.
    const to = this.fit(this.visibleNodes(indices), [], 1.25);
    if (!to) return;
    this.show(to);
    this.remember((nodes) => this.frameNodes(Uint32Array.from(nodes)), indices);
  }
  focusNode(index: number): void {
    if (!this.isVisible(index)) return;
    const [x, cy] = this.at(index);
    this.show({ cx: x + 40, cy, scale: this.clampScale(Math.max(this.cam.scale, 1.1)) });
    this.remember(([i]) => this.focusNode(i!), [index]);
  }
  zoomBy(factor: number): void {
    // From where the camera is going: a second click during the animation adds to the first.
    this.moveTo({ ...this.goal, scale: this.clampScale(this.goal.scale * factor) });
  }
  /** True when the view is zoomed in past the overview (used on lens switches). */
  isExploring(): boolean {
    return this.cam.scale > this.overviewScale * 1.2;
  }
  /** Diagnostics for tests: the current camera and zoom band. */
  getView() {
    return { ...this.cam, overviewScale: this.overviewScale, level: this.level };
  }

  // ---- Frame --------------------------------------------------------------------------------

  protected resizeCanvas(): void {
    this.canvas.width = Math.round(this.width * this.pixelRatio);
    this.canvas.height = Math.round(this.height * this.pixelRatio);
  }
  protected draw(): boolean {
    this.reportZoom(this.cam.scale, ZOOM_BANDS);
    if (this.stale) {
      this.trace();
      this.batchEdges();
    }
    const { ctx, pixelRatio } = this;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const nodes = this.visibleNodes();
    /** Sectors and subsectors with at least one visible company. */
    const shown = ([0, 1] as const).map((axis) => new Set(nodes.map((i) => this.homes[i]![axis])));
    this.drawDiscs(shown[0]!);
    this.drawEdges();
    this.drawNodes(nodes);
    // Before the names, so that no name sits on top of a caption.
    this.drawCaptions(shown[0]!, shown[1]!);
    this.drawNames(nodes);
    return false;
  }
  /**
   * Finds each company's sector and each edge's path. Bundles stop at the sector's edge; single
   * relationships bend through the gate of the company's sector, so lines into one sector share a
   * path (a light form of edge bundling) instead of crossing the cluster in every direction.
   */
  private trace(): void {
    const { nodes, edges } = this.data;
    const { sectors, membership } = this.context;
    this.homes = nodes.ids.map((id) => membership.get(id) ?? [-1, -1]);
    const byAnchor = new Map(sectors.map((s) => [`anchor:${s.id}`, s]));
    this.paths = Array.from(edges.source, (a, e): Path => {
      const b = edges.target[e]!;
      const start = this.at(a);
      let end = this.at(b);
      if (edges.kinds[e] === EdgeKind.Bundle) {
        const sector = byAnchor.get(nodes.ids[b]!);
        if (sector) end = gate(sector, start, sector.r + 6);
      } else {
        // The company end decides the gate (either endpoint may be the company).
        const [company, other] = this.homes[b]![0] >= 0 ? [b, a] : [a, b];
        const home = this.homes[company]![0];
        if (home >= 0 && this.homes[other]![0] !== home) {
          const sector = sectors[home]!;
          return [...start, ...gate(sector, this.at(other), sector.r * 0.95), ...end];
        }
      }
      return [...start, (start[0] + end[0]) / 2, (start[1] + end[1]) / 2, ...end];
    });
  }
  private onScreen(x: number, y: number, margin: number): boolean {
    return x > -margin && y > -margin && x < this.width + margin && y < this.height + margin;
  }
  private highlighted(i: number): boolean {
    return i === this.selected || this.related.has(i);
  }

  /** A faint disc per sector: makes visible what a position means. */
  private drawDiscs(shown: Set<number>): void {
    const { ctx } = this;
    ctx.fillStyle = rgba("#8fc3ea", 0.035);
    ctx.beginPath();
    this.context.sectors.forEach((s, k) => {
      const [x, y] = this.toScreen(s.x, s.y);
      const r = (s.r + 10) * this.cam.scale;
      if (!shown.has(k) || !this.onScreen(x, y, r + 40)) return;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    });
    ctx.fill();
  }

  /** Lines of the selected node or, without a selection, of the hovered one. */
  private isStrong(e: number): boolean {
    const a = this.data.edges.source[e]!;
    const b = this.data.edges.target[e]!;
    if (this.selected === null) return a === this.hovered || b === this.hovered;
    return (
      (a === this.selected && this.related.has(b)) || (b === this.selected && this.related.has(a))
    );
  }
  /**
   * An edge as drawn, in CSS pixels; when it is straight, its control point is its end. Null when it
   * is not drawn: zoomed in on many lines, a faint one is skipped while both ends are off-screen. Picking uses
   * this too, so it tests exactly the lines the person sees.
   */
  private drawnPath(e: number): Path | null {
    const [ax, ay, bx, by, cx, cy] = this.paths[e]!;
    const { scale } = this.cam;
    const [originX, originY] = this.toScreen(0, 0);
    const x = (worldX: number) => worldX * scale + originX;
    const y = (worldY: number) => worldY * scale + originY;
    const strong = this.isStrong(e);
    if (
      !strong &&
      this.level === ZoomLevel.Detail &&
      this.stats.visibleEdges > CROSSING_LIMIT &&
      this.data.edges.kinds[e] !== EdgeKind.Bundle &&
      !this.onScreen(x(ax), y(ay), 24) &&
      !this.onScreen(x(cx), y(cy), 24)
    )
      return null;
    const straight = !strong && this.stats.visibleEdges > FAINT_CURVE_LIMIT;
    return [x(ax), y(ay), x(straight ? cx : bx), y(straight ? cy : by), x(cx), y(cy)];
  }
  private batchEdges(): void {
    const { edges } = this.data;
    const visible = [...edges.source.keys()].filter((e) => this.edgeVisible(e));
    this.stats.visibleEdges = visible.length;
    // Context, not focus: the more lines, the fainter, until something is selected or hovered.
    const faint = Math.min(0.55, 4.2 / Math.sqrt(Math.max(1, visible.length)));
    const batches = new Map<string, EdgeBatch>();
    for (const e of visible) {
      const strong = this.isStrong(e);
      const bundle = edges.kinds[e] === EdgeKind.Bundle;
      const records = Math.log2(edges.weight[e]! + 1);
      let alpha = Math.min(0.6, faint * (0.8 + records * 0.14));
      let lineWidth = bundle ? 0.6 + Math.min(2.2, records * 0.45) : 0.8;
      if (this.selected !== null) {
        alpha = strong ? 0.85 : 0.035;
        lineWidth = strong ? 1.5 : 1;
      } else if (strong) {
        alpha = 0.7;
        lineWidth = bundle ? 1.2 + Math.min(3, records * 0.7) : 1.4;
      }
      const alphaStep = Math.round(alpha * 40);
      const widthStep = Math.round(lineWidth * 4);
      const family = edgeFamily(edges, e);
      const dashed = edges.styles[e] === EdgeStyle.Dashed;
      const key = `${alphaStep} ${widthStep} ${family} ${dashed}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = { edges: [], alpha: alphaStep / 40, width: widthStep / 4, family, dashed };
        batches.set(key, batch);
      }
      batch.edges.push(e);
    }
    // Faint first, so highlighted lines sit on top.
    this.batches = [...batches.values()].sort((a, b) => a.alpha - b.alpha);
  }
  private drawEdges(): void {
    const { ctx, width, height } = this;
    for (const batch of this.batches) {
      ctx.strokeStyle = rgba(this.colors.edge[batch.family]!, batch.alpha);
      ctx.lineWidth = batch.width;
      ctx.setLineDash(batch.dashed ? [4, 3] : []);
      ctx.beginPath();
      for (const e of batch.edges) {
        const path = this.drawnPath(e);
        if (!path) continue;
        const [ax, ay, bx, by, cx, cy] = path;
        if (Math.max(ax, bx, cx) < 0 || Math.min(ax, bx, cx) > width) continue;
        if (Math.max(ay, by, cy) < 0 || Math.min(ay, by, cy) > height) continue;
        ctx.moveTo(ax, ay);
        if (bx === cx && by === cy) ctx.lineTo(cx, cy);
        else ctx.quadraticCurveTo(bx, by, cx, cy);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private nodeRadius(i: number): number {
    const { kinds, weights } = this.data.nodes;
    const company = kinds[i] === NodeKind.Company;
    const w = Math.sqrt(weights?.[i] ?? 1);
    const [min, natural, max] = company ? [2.4, DOT_R, 6.5] : [4.2, 7, 10];
    const r = Math.min(max, Math.max(min * Math.min(1.4, w), natural * w * this.cam.scale));
    if (i === this.selected) return r * 1.35;
    return i === this.hovered ? r * 1.2 : r;
  }
  private drawNodes(nodes: number[]): void {
    const { ctx } = this;
    // Dimmed nodes first; in both layers companies, investors, counterparties, other institutions.
    for (const dim of [true, false])
      for (const [kind, color] of this.colors.node.entries()) {
        const layer = nodes.filter(
          (i) =>
            this.data.nodes.kinds[i] === kind &&
            dim === (this.selected !== null && !this.highlighted(i)),
        );
        if (!layer.length) continue;
        ctx.fillStyle = dim ? rgba(color, 0.22) : color;
        ctx.beginPath();
        for (const i of layer) {
          const [x, y] = this.toScreen(...this.at(i));
          const r = this.nodeRadius(i);
          if (this.onScreen(x, y, r + 2)) this.outline(kind, x, y, r);
        }
        ctx.fill();
        if (dim || kind === NodeKind.Company) continue;
        // Institutions get a dark rim so they stay distinct where lines converge.
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    if (this.selected === null || !this.isVisible(this.selected)) return;
    ctx.strokeStyle = this.colors.accent;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const ring = this.nodeRadius(this.selected) + 4;
    ctx.arc(...this.toScreen(...this.at(this.selected)), ring, 0, Math.PI * 2);
    ctx.stroke();
  }
  private outline(kind: number, x: number, y: number, r: number): void {
    const { ctx } = this;
    const [first, ...rest] = (SHAPES[kind] ?? []).map(([dx, dy]): Vec2 => [x + dx * r, y + dy * r]);
    if (first) {
      ctx.moveTo(...first);
      for (const point of rest) ctx.lineTo(...point);
      ctx.closePath();
    } else {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
  }

  private haloText(text: string, x: number, y: number, fill: string, halo: number): void {
    const { ctx } = this;
    ctx.strokeStyle = INK;
    ctx.lineWidth = halo;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  }
  /**
   * Hub and sector captions always (they orient the map), subsector captions once zoomed in. None
   * covers another one, or leaves the uncovered area to sit under the lens bar, legend or toolbar.
   */
  private drawCaptions(shownSectors: Set<number>, shownSubsectors: Set<number>): void {
    const { ctx, colors, view } = this;
    const { sectors, subsectors, hub, hubLabel } = this.context;
    const selection = this.selected !== null;
    this.captions = [];
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const widthOf = (text: string, look: typeof SECTOR_CAPTION) => {
      ctx.font = look.font;
      return ctx.measureText(text).width + 8;
    };
    /** Draws the caption around (x, y) if there is room for it. */
    const place = (
      text: string,
      look: typeof SECTOR_CAPTION,
      fill: string,
      x: number,
      y: number,
      target: Omit<CaptionHit, keyof Rect> = {},
    ): boolean => {
      const { height, halo } = look;
      const width = widthOf(text, look);
      const box = { x: x - width / 2, y: y - height / 2, width, height };
      if (!fits(box.x, box, view, this.captions)) return false;
      this.haloText(text, x, y, fill, halo);
      this.captions.push({ ...box, ...target });
      return true;
    };

    if (hubLabel && hub.rx > 0) {
      const [x, y] = this.toScreen(0, -hub.ry);
      place(hubLabel.toUpperCase(), SMALL_CAPTION, rgba(colors.muted, 0.8), x, y - 12);
    }
    // Largest sectors first. A caption with no room above its disc's top edge goes just below it.
    for (const [k, s] of [...sectors.entries()].sort(([, a], [, b]) => b.r - a.r)) {
      const [centre, top] = this.toScreen(s.x, s.y - s.r);
      if (!shownSectors.has(k) || !this.onScreen(centre, top, s.r * this.cam.scale + 40)) continue;
      const touched = [this.selected, ...this.related].some(
        (i) => i !== null && this.homes[i]![0] === k,
      );
      const fill = selection && !touched ? rgba(colors.text2, 0.45) : colors.text2;
      const room = widthOf(s.label, SECTOR_CAPTION) / 2 + 2;
      const x = Math.min(view.x + view.width - room, Math.max(view.x + room, centre));
      const target: Partial<CaptionHit> = { anchor: `anchor:${s.id}`, home: [0, k] };
      const draw = (y: number) => place(s.label, SECTOR_CAPTION, fill, x, y, target);
      if (!draw(top - 12)) draw(top + 12);
    }
    if (this.cam.scale < COMPANY_LABEL_SCALE || !this.labelsEnabled) return;
    subsectors.forEach((s, k) => {
      if (!shownSubsectors.has(k) || s.r === 0) return;
      const [x, y] = this.toScreen(s.x, s.y);
      const fill = rgba(colors.muted, selection ? 0.5 : 0.95);
      const target: Partial<CaptionHit> = { anchor: `subanchor:${s.id}`, home: [1, k] };
      place(s.label.toUpperCase(), SMALL_CAPTION, fill, x, y, target);
    });
  }

  private drawNames(nodes: number[]): void {
    const { ctx } = this;
    const { kinds, labels } = this.data.nodes;
    const selection = this.selected !== null;
    const companies = nodes.filter((i) => kinds[i] === NodeKind.Company).length;
    // A short result list (a search, a narrow filter) is always named, whatever the zoom.
    const nameAll = this.cam.scale >= COMPANY_LABEL_SCALE || companies <= SMALL_SET;
    this.names = this.placeNames(
      (kind) => (kind === NodeKind.Company ? 4 : 3),
      (i, rank) => {
        if (kinds[i] === NodeKind.Anchor) return null;
        if (!nameAll && (rank === 4 || (rank === 3 && selection))) return null;
        const [x, y] = this.toScreen(...this.at(i));
        const offscreen = !inside(x, y, this.view);
        if (offscreen && rank >= 3) return null;
        // A highlighted node outside the view cannot be named, but still counts as unnamed.
        return { x: offscreen ? -Infinity : x, y, gap: this.nodeRadius(i) + 2 };
      },
      this.captions,
    );
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const { index, x, y, priority } of this.names) {
      const strong = index === this.selected || index === this.hovered;
      let fill = NAME_COLORS[kinds[index]!]!;
      if (selection && priority >= 3) fill = rgba(this.colors.text2, 0.4);
      if (strong) fill = STRONG_NAME;
      ctx.font = strong ? LABEL_FONT_STRONG : LABEL_FONT;
      this.haloText(labels[index]!, x + 4, y + 10, fill, 3.5);
    }
  }

  // ---- Picking and input --------------------------------------------------------------------

  private pickNode(x: number, y: number): number | null {
    const name = this.names.find((n) => inside(x, y, n));
    if (name) return name.index;
    const { scale } = this.cam;
    const [worldX, worldY] = this.toWorld(x, y);
    let best: number | null = null;
    let bestDistance = Infinity;
    for (const i of this.visibleNodes()) {
      const kind = this.data.nodes.kinds[i];
      if (kind === NodeKind.Anchor) continue;
      const [nodeX, nodeY] = this.at(i);
      const dx = worldX - nodeX;
      const dy = worldY - nodeY;
      let distance = Math.hypot(dx, dy) * scale;
      // Once names are shown, a company's whole reserved box (dot and name) is its target, so a
      // click inside a cluster means a company, not one of the faint lines passing under it.
      const inBox =
        scale >= COMPANY_LABEL_SCALE &&
        kind === NodeKind.Company &&
        dx >= -DOT_R - 2 &&
        dx <= LABEL_GAP + this.labelWidths[i]! &&
        Math.abs(dy) <= ROW_H / 2;
      if (!inBox) {
        if (distance > Math.max(NODE_SNAP_PX, this.nodeRadius(i) + 4)) continue;
        // Dimmed nodes are harder to hit, so a selection's neighbours win ties.
        if (this.selected !== null && !this.highlighted(i)) distance += 3;
      }
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return best;
  }
  private pickCaption(x: number, y: number): CaptionHit | undefined {
    return this.captions.find((c) => c.home && inside(x, y, c));
  }
  private pickEdges(x: number, y: number): number[] {
    const segments: ProjectedSegment[] = [];
    for (const index of this.paths.keys()) {
      const path = this.edgeVisible(index) && this.drawnPath(index);
      if (!path) continue;
      const [ax, ay, bx, by, cx, cy] = path;
      const steps = bx === cx && by === cy ? 1 : CURVE_PICK_STEPS;
      let from: Vec2 = [ax, ay];
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const at = (a: number, b: number, c: number) =>
          (1 - t) ** 2 * a + 2 * (1 - t) * t * b + t ** 2 * c;
        const to: Vec2 = [at(ax, bx, cx), at(ay, by, cy)];
        segments.push({ index, ax: from[0], ay: from[1], bx: to[0], by: to[1], az: 0, bz: 0 });
        from = to;
      }
    }
    return edgeCandidates(x, y, segments, EDGE_PICK_PX);
  }
  private click(x: number, y: number): void {
    const caption = this.pickCaption(x, y);
    const index = this.pickNode(x, y) ?? this.data.nodes.ids.indexOf(caption?.anchor ?? "");
    if (index !== -1) this.emit("nodeClick", { index });
    else if (caption) {
      // The scene has no node for this caption: frame its companies instead.
      const [axis, region] = caption.home!;
      const companies = this.visibleNodes().filter((i) => this.homes[i]![axis] === region);
      this.frameNodes(Uint32Array.from(companies));
    } else this.clickEdges(this.pickEdges(x, y));
  }

  /** Starts a drag or a pinch from the pointers and camera as they are now. */
  private grab(moved: number): void {
    this.gesture = this.pointers.size ? { ...this.grip(), cam: this.cam, moved } : null;
  }
  /**
   * Middle of the two pressed pointers, and how far apart they are. One pointer pans; so does the
   * last of three or more.
   */
  private grip() {
    const pressed = [...this.pointers.values()];
    const [a, b = a] = pressed.length === 2 ? pressed : pressed.slice(-1);
    return {
      x: (a!.x + b!.x) / 2,
      y: (a!.y + b!.y) / 2,
      spread: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1,
    };
  }
  private pointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    this.pointers.set(event.pointerId, this.local(event));
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // A pointer that is already gone (or synthetic) cannot be captured; panning still works.
    }
    this.holdAt(this.cam);
    this.grab(this.pointers.size === 2 ? Infinity : 0);
  };
  private pointerMove = (event: PointerEvent): void => {
    const { x, y } = this.local(event);
    if (!this.gesture) {
      const node = this.pickNode(x, y);
      this.setHover(node);
      if (node === null) this.canvas.style.cursor = this.pickCaption(x, y) ? "pointer" : "grab";
      return;
    }
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, { x, y });
    const from = this.gesture;
    const now = this.grip();
    from.moved = Math.max(from.moved, Math.hypot(now.x - from.x, now.y - from.y));
    if (from.moved < PAN_PX) return;
    this.canvas.style.cursor = "grabbing";
    // A pan keeps the zoom as it is, even where a stopped animation left it outside the limits.
    let { scale } = from.cam;
    if (this.pointers.size === 2) scale = this.clampScale((scale * now.spread) / from.spread);
    this.moveTo(this.carry(from.cam, from.x, from.y, now.x, now.y, scale), false);
  };
  private pointerUp = (event: PointerEvent): void => {
    if (!this.gesture || !this.pointers.delete(event.pointerId)) return;
    const { moved } = this.gesture;
    // After a pinch the remaining finger pans on from here, and its release is not a click.
    this.grab(Infinity);
    if (this.gesture) return;
    this.canvas.style.cursor = this.hovered === null ? "grab" : "pointer";
    const { x, y } = this.local(event);
    if (moved < DRAG_PX) this.click(x, y);
  };
  private pointerCancel = (event: PointerEvent): void => {
    this.pointers.delete(event.pointerId);
    this.grab(Infinity);
    this.setHover(null);
  };
  private wheel = (event: WheelEvent): void => {
    event.preventDefault();
    const { x, y } = this.local(event);
    const delta = event.deltaY * WHEEL_PX[event.deltaMode]!;
    const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018));
    this.moveTo(this.carry(this.cam, x, y, x, y, this.clampScale(this.cam.scale * factor)), false);
  };
  private doubleClick = (event: MouseEvent): void => {
    const { x, y } = this.local(event);
    if (this.pickNode(x, y) !== null) return;
    const scale = this.clampScale(this.cam.scale * (event.shiftKey ? 0.5 : 2));
    this.moveTo(this.carry(this.cam, x, y, x, y, scale));
  };
  private keyDown = (event: KeyboardEvent): void => {
    const { key } = event;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const pan = PAN_KEYS[key];
    if (pan) {
      const { cx, cy, scale } = this.cam;
      const step = 80 / scale;
      this.moveTo({ cx: cx + pan[0] * step, cy: cy + pan[1] * step, scale }, false);
    } else if (key === "+" || key === "=") this.zoomBy(1.3);
    else if (key === "-" || key === "_") this.zoomBy(1 / 1.3);
    else if (key === "0") this.resetCamera();
    else if (key === "Escape") this.emit("backgroundClick", {});
    else return;
    event.preventDefault();
  };
}
