/**
 * Deterministic, compile-time layout (ARCHITECTURE §4 Layout, D-07).
 *
 * - Companies: positioned by primary classification (sector cluster → subsector sub-cluster),
 *   identical in every lens. Existing positions from a previous snapshot are kept (stability).
 * - Institutions: outer shell in the direction of the sectors they are related to; generalists
 *   (no sector ≥ 40% of relationships) sit in a distinct band above the universe.
 * - Distance carries one meaning only: same or different technology classification.
 */
import { groupBy } from "../../src/domain/collections";
import type { GraphView, Vec3 } from "../../src/domain/schema/snapshot";

export const DISTANCE_MEANING =
  "Companies are placed by primary technology classification: same subsector = same cluster, same sector = neighbouring clusters. Institutions sit outside the universe, toward the sectors of their documented relationships. Distance implies nothing else.";

/**
 * Bump whenever the geometry below changes. Previous positions are only reused (stability, D-07)
 * within the same layout version; a new version re-lays every company once.
 */
export const LAYOUT_VERSION = "2";

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Stable 32-bit hash for deterministic placement independent of input order. */
function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function fibonacciPoint(i: number, n: number, radius: number, flatten = 1): Vec3 {
  const y = n === 1 ? 0 : 1 - (2 * (i + 0.5)) / n;
  const r = Math.sqrt(1 - y * y);
  const t = i * GOLDEN;
  return [Math.cos(t) * r * radius, y * radius * flatten, Math.sin(t) * r * radius];
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const distance = (a: Vec3, b: Vec3) => Math.hypot(...subtract(a, b));

export function layoutUniverse(input: {
  sectors: { id: string; label: string; subsectorIds: string[] }[];
  /** Subsector id → label, for subsector anchors (Industry lens, labelled when zoomed in). */
  subsectorLabels?: Record<string, string>;
  companies: { id: string; sectorId: string; subsectorId: string }[];
  previous?: Record<string, Vec3>;
}) {
  const sectorCenters: Record<string, Vec3> = {};
  const subCenters: Record<string, Vec3> = {};
  const anchors: GraphView["anchors"] = [];
  const subAnchors: NonNullable<GraphView["subAnchors"]> = [];
  input.sectors.forEach(({ id: sectorId, label, subsectorIds }, i) => {
    // A flattened sphere reads well on wide screens while keeping genuine depth.
    const center = fibonacciPoint(i, input.sectors.length, 380, 0.6);
    sectorCenters[sectorId] = center;
    anchors.push({ id: `anchor:${sectorId}`, label, position: add(center, [0, 100, 0]) });
    subsectorIds.forEach((subsectorId, j) => {
      // Only sectors with several sub-clusters need subsector labels; above each cluster's centre.
      const several = subsectorIds.length > 1;
      const sub = several ? add(center, fibonacciPoint(j, subsectorIds.length, 72)) : center;
      subCenters[subsectorId] = sub;
      if (several)
        subAnchors.push({
          id: `subanchor:${subsectorId}`,
          label: input.subsectorLabels?.[subsectorId] ?? subsectorId,
          sectorId,
          subsectorId,
          position: add(sub, [0, 40, 0]),
        });
    });
  });

  const companies: Record<string, Vec3> = {};
  for (const [subsectorId, members] of groupBy(input.companies, (c) => c.subsectorId)) {
    const center = subCenters[subsectorId] ?? [0, 0, 0];
    // Order by stable hash so adding a company does not reshuffle its neighbours.
    const ids = members.map((c) => c.id).sort((a, b) => hash32(a) - hash32(b));
    // Reuse a previous position only if it still belongs to this sub-cluster: a company whose
    // classification changed must move to its new cluster.
    const kept = new Map<string, Vec3>();
    for (const id of ids) {
      const previous = input.previous?.[id];
      if (previous && distance(previous, center) < 140) kept.set(id, previous);
    }
    const taken = [...kept.values()];
    let slot = 0;
    // Pack new (or reclassified) companies on growing shells around the sub-centre.
    const nextFree = (): Vec3 => {
      for (;;) {
        const shell = Math.floor(Math.cbrt(slot)) + 1;
        const p = add(center, fibonacciPoint(slot % 97, 97, 12 + shell * 15));
        slot++;
        if (taken.every((t) => distance(t, p) > 8)) {
          taken.push(p);
          return p;
        }
      }
    };
    for (const id of ids) companies[id] = kept.get(id) ?? nextFree();
  }
  return { companies, sectorCenters, anchors, subAnchors };
}

/**
 * Institutions on an outer shell toward their related sectors. `related` maps an
 * institution to the sector of each of its relationships. Light deterministic repulsion keeps markers apart.
 */
export function layoutInstitutions(
  related: Map<string, string[]>,
  sectorCenters: Record<string, Vec3>,
): Record<string, Vec3> {
  const shell = 640;
  const out: Record<string, Vec3> = {};
  for (const [id, sectors] of related) {
    const [top] = [...groupBy(sectors, (s) => s).values()].sort((a, b) => b.length - a.length);
    const h = hash32(id);
    const direction = sectorCenters[top![0]!];
    if (direction && top!.length / sectors.length >= 0.4) {
      const angle = Math.atan2(direction[2], direction[0]) + ((h % 1000) / 1000 - 0.5) * 0.5;
      const elevation =
        (direction[1] / Math.hypot(...direction)) * 0.6 + (((h >> 10) % 100) / 100 - 0.5) * 0.25;
      out[id] = [
        Math.cos(angle) * shell * Math.cos(elevation),
        Math.sin(elevation) * shell * 0.75,
        Math.sin(angle) * shell * Math.cos(elevation),
      ];
    } else {
      // Multi-sector band: a ring above the universe, so generalists never collapse to the centre.
      const angle = ((h % 3600) / 3600) * Math.PI * 2;
      out[id] = [Math.cos(angle) * 380, 460 + ((h >> 12) % 60), Math.sin(angle) * 380];
    }
  }
  const ids = Object.keys(out).sort();
  for (let round = 0; round < 30; round++)
    ids.forEach((id, i) => {
      for (const other of ids.slice(i + 1)) {
        const apart = subtract(out[id]!, out[other]!);
        const gap = Math.hypot(...apart);
        if (gap === 0 || gap >= 42) continue;
        const force = ((42 - gap) / gap) * 0.5;
        const push: Vec3 = [apart[0] * force, apart[1] * force, apart[2] * force];
        out[id] = add(out[id]!, push);
        out[other] = subtract(out[other]!, push);
      }
    });
  return out;
}
