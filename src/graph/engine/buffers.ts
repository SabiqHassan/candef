import { EdgeKind, edgeFamily, type SceneData } from "./types";

export const NODE_COLORS = [0xa6c4dd, 0xbcb196, 0x87a89b, 0xa1a8ae, 0x708a9d];
export const NODE_RADII = [1.25, 2.2, 1.8, 2.15, 2.4];
/**
 * Edge colours by EdgeFamily (linear; the shader encodes to sRGB, which desaturates, so these are
 * deliberately stronger than they look). On screen ≈ capital #99b3c4, procurement #7bb39a,
 * grant #c4a661, matching the `--edge-*` tokens.
 */
export const EDGE_COLORS: [number, number, number][] = [
  [0.32, 0.44, 0.55],
  [0.2, 0.45, 0.32],
  [0.55, 0.38, 0.12],
  [0.35, 0.38, 0.41], // Corporate lineage: neutral grey, separate from capital and government money.
];
/** A bundle is drawn as an arc of this many straight segments. */
const BUNDLE_SEGMENTS = 12;

/** The nodes of one kind: their indices, and per node its opacity and relative size. */
export interface InstanceBuffer {
  indices: number[];
  alpha: Float32Array;
  scale: Float32Array;
}
/** The edges of one style, two vertices per segment. */
export interface SegmentBuffer {
  indices: number[];
  /** One edge ID per tessellated segment, used by screen-space picking. */
  segmentIndices: number[];
  positions: Float32Array;
  colors: Float32Array;
  alpha: Float32Array;
  /** Distance along the edge, for dashes. */
  distance: Float32Array;
}
export function buildBuffers(
  data: SceneData,
  mask: Uint8Array | null,
  selected: number | null,
  related: ReadonlySet<number>,
  positions = data.nodes.positions,
  edgeMask: Uint8Array | null = null,
) {
  const { nodes: n, edges: e } = data;
  const shown = (i: number) => !mask || !!mask[i];
  const alphaOf = (i: number) => {
    if (!shown(i)) return 0;
    return selected === null || selected === i || related.has(i) ? 1 : 0.24;
  };
  const scaleOf = (i: number) => {
    if (!shown(i)) return 0;
    const emphasis = related.has(i) ? 1.3 : 1;
    return (i === selected ? 1.8 : emphasis) * Math.sqrt(n.weights?.[i] ?? 1);
  };
  const nodes: InstanceBuffer[] = NODE_RADII.map((_, kind) => {
    const indices = n.ids.flatMap((_, i) => (n.kinds[i] === kind ? [i] : []));
    return {
      indices,
      alpha: Float32Array.from(indices, alphaOf),
      scale: Float32Array.from(indices, scaleOf),
    };
  });
  const visibleNodes = n.ids.filter((_, i) => shown(i)).length;

  const styles: number[][] = [[], []];
  for (let i = 0; i < e.count; i++)
    if ((!edgeMask || edgeMask[i]) && shown(e.source[i]!) && shown(e.target[i]!))
      styles[e.styles[i]!]!.push(i);
  const visibleEdges = styles[0]!.length + styles[1]!.length;
  // Few lines are plainly visible; from about 280 they are a faint background.
  const densityAlpha = Math.min(0.36, 3 / Math.sqrt(Math.max(1, visibleEdges)));
  const opacity = (i: number, a: number, b: number) => {
    const emphasized = (a === selected && related.has(b)) || (b === selected && related.has(a));
    if (selected !== null) return emphasized ? 0.8 : 0.012;
    const byKind = e.kinds[i] === EdgeKind.Bundle ? 0.6 : 1;
    return Math.min(0.45, densityAlpha * byKind * (0.8 + Math.log2(e.weight[i]! + 1) * 0.12));
  };
  const edges = styles.map((indices): SegmentBuffer => {
    const segmentIndices: number[] = [];
    const vertices: number[] = [];
    const colors: number[] = [];
    const alpha: number[] = [];
    const distance: number[] = [];
    for (const i of indices) {
      const a = e.source[i]!;
      const b = e.target[i]!;
      const color = EDGE_COLORS[edgeFamily(e, i)]!;
      const edgeAlpha = opacity(i, a, b);
      const curved = e.kinds[i] === EdgeKind.Bundle;
      const steps = curved ? BUNDLE_SEGMENTS : 1;
      let travelled = 0;
      let start = edgePoint(positions, a, b, 0, curved);
      for (let s = 1; s <= steps; s++) {
        const end = edgePoint(positions, a, b, s / steps, curved);
        const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
        segmentIndices.push(i);
        vertices.push(...start, ...end);
        colors.push(...color, ...color);
        alpha.push(edgeAlpha, edgeAlpha);
        distance.push(travelled, travelled + length);
        travelled += length;
        start = end;
      }
    }
    return {
      indices,
      segmentIndices,
      positions: new Float32Array(vertices),
      colors: new Float32Array(colors),
      alpha: new Float32Array(alpha),
      distance: new Float32Array(distance),
    };
  });
  return { nodes, edges, visibleNodes, visibleEdges };
}
/** Stable quadratic arc: bend perpendicular to the endpoints, with a vertical fallback. */
export function edgePoint(
  positions: Float32Array,
  a: number,
  b: number,
  t: number,
  curved: boolean,
): [number, number, number] {
  const dx = positions[b * 3]! - positions[a * 3]!,
    dy = positions[b * 3 + 1]! - positions[a * 3 + 1]!;
  const length = Math.hypot(dx, dy);
  const bend = curved ? 0.16 * 4 * t * (1 - t) : 0;
  return [
    positions[a * 3]! + dx * t - dy * bend,
    positions[a * 3 + 1]! + dy * t + (length > 0 ? dx : 20) * bend,
    positions[a * 3 + 2]! + (positions[b * 3 + 2]! - positions[a * 3 + 2]!) * t,
  ];
}
export function validateData({ nodes: n, edges: e }: SceneData): void {
  const perNode = [n.ids, n.labels, n.kinds, n.weights, n.labelDetailOnly];
  const perEdge = [e.source, e.target, e.kinds, e.styles, e.weight, e.families];
  if (
    n.positions.length !== n.count * 3 ||
    perNode.some((a) => a && a.length !== n.count) ||
    perEdge.some((a) => a && a.length !== e.count)
  )
    throw new RangeError("Invalid scene buffer lengths");
  if (new Set(n.ids).size !== n.count) throw new RangeError("Node IDs must be unique");
  if (n.kinds.some((kind) => kind > 4)) throw new RangeError("Invalid node kind");
  if (!n.positions.every(Number.isFinite)) throw new RangeError("Positions must be finite");
  if (n.weights?.some((weight) => !Number.isFinite(weight) || weight <= 0))
    throw new RangeError("Node weights must be positive and finite");
  for (let i = 0; i < e.count; i++)
    if (
      e.source[i]! >= n.count ||
      e.target[i]! >= n.count ||
      e.kinds[i]! > 2 ||
      e.styles[i]! > 1 ||
      (e.families?.[i] ?? 0) > 2 ||
      !e.weight[i]
    )
      throw new RangeError("Invalid edge");
}
