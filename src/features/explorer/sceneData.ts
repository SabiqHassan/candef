/**
 * Snapshot → renderer buffers, per lens, plus progressive-disclosure rules (M1-B readability).
 *
 * Disclosure policy (what is drawn, never what exists):
 * - A view with few relationships (FEW_LINES) draws each of them at every zoom, as at detail zoom
 *   below. The bundles are for views in which that would be a tangle.
 * - Capital, overview/region zoom: investor→sector bundles only. Detail zoom: individual edges.
 * - Government, overview/region zoom: counterparty→sector bundles, procurement and grants kept
 *   separate. Detail zoom: procurement edges at or above the CA$ threshold (P-16), plus grants.
 *   A procurement bundle is drawn only if it contains an above-threshold relationship.
 *   Grants (edges and bundles) follow the grants toggle.
 * - Any selection: every documented relationship of the selected entity, regardless of threshold.
 * - Industry: only verified corporate lineage, on selection; position means classification.
 * - Time view (docs/TIME_VIEW.md): with a time filter, only relationships whose records fall in the
 *   selected time exist in the scene at all; bundles are recomputed from those.
 */
import {
  EdgeFamily,
  EdgeKind,
  EdgeStyle,
  NodeKind,
  ZoomLevel,
  type SceneData,
} from "../../graph/engine/types";
import type { SnapshotIndex } from "../../domain";
import type { GraphEdgeView, OrgView } from "../../domain/schema/snapshot";
import { applyTimeFilter, type TimeFilter, type TimeStats } from "../../domain/time";
import type { Lens } from "./explorerState";

/** Up to this many relationships in a view, each gets its own line from the start (P-73). */
export const FEW_LINES = 300;

export interface LensScene {
  lens: Lens;
  /** Few enough relationships to draw each at every zoom. A filter never changes this. */
  few: boolean;
  data: SceneData;
  ids: string[];
  indexOf: Map<string, number>;
  edges: GraphEdgeView[];
  /** node index → incident edge indices. */
  incident: number[][];
  anchorSector: Map<number, string>;
  /** Subsector anchors (Industry lens): node index → subsector id. */
  anchorSubsector: Map<number, string>;
  /** What a time filter left out; null when no filter applies. */
  timeStats: TimeStats | null;
}

const EDGE_KIND: Record<GraphEdgeView["kind"], EdgeKind> = {
  capital: EdgeKind.Capital,
  bundle: EdgeKind.Bundle,
  procurement: EdgeKind.Agreement,
  grant: EdgeKind.Agreement,
  lineage: EdgeKind.Agreement,
};
/** A bundle's family is the relationship it summarizes. */
const familyOf = (e: GraphEdgeView) => (e.kind === "bundle" ? (e.family ?? "capital") : e.kind);

function institutionKind(o: OrgView, lens: Lens) {
  if (lens === "capital") return NodeKind.Investor;
  return o.kind === "government_body" ? NodeKind.Counterparty : NodeKind.OtherInstitution;
}

export function buildLensScene(
  ix: SnapshotIndex,
  lens: Lens,
  time: TimeFilter | null = null,
  showGrants = true,
): LensScene {
  const { positions, anchors, subAnchors = [], lenses } = ix.snap.graph;
  const anchorSector = new Map<number, string>();
  const anchorSubsector = new Map<number, string>();
  const nodes = ix.companies.map((c) => ({
    id: c.id,
    label: c.name,
    kind: NodeKind.Company as NodeKind,
    position: positions[c.id] ?? [0, 0, 0],
    weight: c.weight,
  }));
  // A company that also invests (or contracts) keeps its one company node; its lines attach there.
  const companyIds = new Set(nodes.map((n) => n.id));
  const institutionIds = lenses[lens].institutionIds.filter((id) => !companyIds.has(id));
  for (const id of institutionIds) {
    const o = ix.org.get(id);
    const position = positions[`${lens}:${id}`];
    if (!o || !position) continue;
    const weight = Math.min(3, 1 + (ix.portfolio.get(id)?.size ?? 0) / 12);
    const kind = institutionKind(o, lens);
    nodes.push({ id, label: o.name, kind, position, weight });
  }
  for (const a of anchors) {
    anchorSector.set(nodes.length, a.id.replace("anchor:", ""));
    nodes.push({ ...a, kind: NodeKind.Anchor, weight: 1 });
  }
  if (lens === "industry")
    for (const a of subAnchors) {
      anchorSector.set(nodes.length, a.sectorId);
      anchorSubsector.set(nodes.length, a.subsectorId);
      nodes.push({ ...a, kind: NodeKind.Anchor, weight: 0.6 });
    }
  const ids = nodes.map((n) => n.id);
  const indexOf = new Map(ids.map((id, i) => [id, i]));

  const lines =
    lens === "industry" ? lenses[lens].edges : [...lenses[lens].edges, ...lenses[lens].bundles];
  const timed = applyTimeFilter(lines, lens === "industry" ? null : time, showGrants);
  const edges = timed.edges.filter((e) => indexOf.has(e.source) && indexOf.has(e.target));
  const source = Uint32Array.from(edges.map((e) => indexOf.get(e.source)!));
  const target = Uint32Array.from(edges.map((e) => indexOf.get(e.target)!));
  const incident: number[][] = ids.map(() => []);
  edges.forEach((_, i) => {
    incident[source[i]!]!.push(i);
    incident[target[i]!]!.push(i);
  });

  return {
    lens,
    few: lenses[lens].edges.length <= FEW_LINES,
    ids,
    indexOf,
    edges,
    incident,
    anchorSector,
    anchorSubsector,
    timeStats: timed.stats,
    data: {
      nodes: {
        count: ids.length,
        ids,
        labels: nodes.map((n) => n.label),
        kinds: Uint8Array.from(nodes.map((n) => n.kind)),
        positions: Float32Array.from(nodes.flatMap((n) => n.position)),
        weights: Float32Array.from(nodes.map((n) => n.weight)),
        labelDetailOnly: Uint8Array.from(ids.map((_, i) => Number(anchorSubsector.has(i)))),
      },
      edges: {
        count: edges.length,
        source,
        target,
        kinds: Uint8Array.from(edges.map((e) => EDGE_KIND[e.kind])),
        styles: Uint8Array.from(
          edges.map((e) => (e.style === "solid" ? EdgeStyle.Solid : EdgeStyle.Dashed)),
        ),
        weight: Uint16Array.from(edges.map((e) => Math.min(65535, e.weight))),
        families: Uint8Array.from(edges.map((e) => EdgeFamily[familyOf(e)])),
      },
    },
  };
}

interface DisclosureInput {
  selected: number | null;
  zoom: ZoomLevel;
  showGrants: boolean;
  thresholdCad: number;
}

export function edgeMask(scene: LensScene, input: DisclosureInput): Uint8Array {
  const { selected, showGrants, thresholdCad } = input;
  const detail = scene.few || input.zoom === ZoomLevel.Detail;
  const entity = selected !== null && !scene.anchorSector.has(selected) ? selected : null;
  const { source, target } = scene.data.edges;
  const drawn = scene.edges.map((e, i) => {
    const single = e.kind !== "bundle";
    const grant = familyOf(e) === "grant";
    if (grant && !showGrants) return 0;
    if (entity !== null) return Number(single && (source[i] === entity || target[i] === entity));
    if (scene.lens === "industry" || single !== detail) return 0;
    return Number(scene.lens === "capital" || grant || (e.valueCad ?? 0) >= thresholdCad);
  });
  return Uint8Array.from(drawn);
}

/** The node at the other end of edge `e`. */
function otherEnd({ data: { edges } }: LensScene, e: number, node: number): number {
  return edges.source[e] === node ? edges.target[e]! : edges.source[e]!;
}

/** Nodes related to a selection through any documented relationship in this lens. */
export function relatedNodes(scene: LensScene, selected: number, showGrants: boolean): Uint32Array {
  if (scene.anchorSector.has(selected)) return new Uint32Array();
  const out = new Set<number>();
  for (const i of scene.incident[selected] ?? []) {
    const { kind } = scene.edges[i]!;
    if (kind === "bundle" || (kind === "grant" && !showGrants)) continue;
    out.add(otherEnd(scene, i, selected));
  }
  return Uint32Array.from(out);
}

/**
 * Visibility from company filters; institutions/anchors shown only if they relate to a visible
 * company. With grants hidden, a body that only gave grants has no relationship left to show.
 */
export function nodeMask(
  scene: LensScene,
  visibleCompanies: ReadonlySet<string>,
  ix: SnapshotIndex,
  showGrants = true,
): Uint8Array {
  const sectors = new Set<string>();
  const subsectors = new Set<string>();
  for (const id of visibleCompanies) {
    const segment = ix.org.get(id)?.segment.value;
    if (!segment) continue;
    sectors.add(segment.sectorId);
    subsectors.add(segment.id);
  }
  return Uint8Array.from(scene.ids, (id, i) => {
    if (visibleCompanies.has(id)) return 1;
    const subsector = scene.anchorSubsector.get(i);
    if (subsector !== undefined) return Number(subsectors.has(subsector));
    const sector = scene.anchorSector.get(i);
    if (sector !== undefined) return Number(sectors.has(sector));
    const neighbours = scene.incident[i]!.filter(
      (e) => showGrants || familyOf(scene.edges[e]!) !== "grant",
    ).map((e) => scene.ids[otherEnd(scene, e, i)]!);
    return Number(neighbours.some((n) => visibleCompanies.has(n)));
  });
}

/** What is on the map: a line needs both of its ends, and a filter can hide either. */
export function drawnCounts({ data }: LensScene, nodes: Uint8Array, edges: Uint8Array) {
  const { kinds } = data.nodes;
  const { source, target } = data.edges;
  const institution = (kind: number) => kind !== NodeKind.Company && kind !== NodeKind.Anchor;
  return {
    institutions: nodes.filter((shown, i) => shown && institution(kinds[i]!)).length,
    lines: edges.filter((shown, e) => shown && nodes[source[e]!] && nodes[target[e]!]).length,
  };
}
