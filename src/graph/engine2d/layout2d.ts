/**
 * 2D layout for the network prototype (a proposal under review, not production).
 *
 * Same meaning as the 3D layout (D-07, pipeline/compile/layout.ts):
 * - Companies are placed by primary technology classification only (sector region → subsector
 *   band) and sit at the same place in every lens.
 * - Institutions sit toward the sectors of their documented relationships. Specialists (one sector
 *   holds at least 40% of their relationships, the 3D rule) sit just outside that sector; generalists
 *   sit in the central hub, pulled toward the centre of gravity of their related companies.
 * - Distance between companies means only "same or different classification".
 *
 * What is new in 2D: every company keeps a reserved box wide enough for its name, so at zoom 1
 * (world units = CSS pixels) no two names overlap. Sectors sit on a ring around an open hub, so lines
 * from generalists run rhoOf through empty space instead of across other clusters.
 *
 * Deterministic: the same input gives the same output (no randomness, no simulation, no font
 * measurement), so the layout could move to compile time unchanged.
 */
import { compareNames } from "../../domain";
import { groupBy } from "../../domain/collections";
import type { Snapshot } from "../../domain/schema/snapshot";
import { estimateTextWidth } from "./textWidth";

export type Vec2 = [number, number];
export const LENS_IDS = ["capital", "contracts", "industry"] as const;
export type LensId = (typeof LENS_IDS)[number];

/** World units per company row; world units equal CSS pixels at zoom 1. */
export const ROW_H = 22;
/** Company dot radius at zoom 1 (world units); the renderer clamps the on-screen size. */
export const DOT_R = 4;
/** Dot centre to label start, in CSS pixels (the renderer uses the same constant). */
export const LABEL_GAP = 8;
/** Subsector captions are drawn smaller than names (the renderer uses the same size). */
export const CAPTION_PX = 10.5;
const ITEM_GAP = 14;
const SECTOR_GAP = 70;
const RING_GAP = 90;
const INST_H = 28;
const INST_R = 7;
/** Free space kept to the side of an institution's name. */
const INST_MARGIN = 6;
/** Wider than tall, like the screens the explorer runs on (semi-axis ratio² ≈ 1.35). */
const ASPECT = Math.sqrt(1.35);
/** The 3D rule for "specialist" institutions (pipeline/compile/layout.ts). */
const SPECIALIST_SHARE = 0.4;
const UNCLASSIFIED = "__unclassified";

export type LayoutInput = ReturnType<typeof layoutInputFromSnapshot>;

export interface Region {
  id: string;
  label: string;
  /** Sector: disc centre. Subsector: caption centre (top of its band). */
  x: number;
  y: number;
  /** Sector: disc radius. Subsector: half the caption width, 0 without a caption. */
  r: number;
}

export interface Layout2D {
  /** Companies, sector anchors (`anchor:<id>`) and subsector anchors (`subanchor:<id>`); every lens. */
  positions: Map<string, Vec2>;
  /** Institutions, per lens (an institution may sit elsewhere in another lens, as in 3D). */
  institutions: Record<LensId, Map<string, Vec2>>;
  sectors: Region[];
  subsectors: Region[];
  /** Company id → [index into `sectors`, index into `subsectors`]. */
  membership: Map<string, [number, number]>;
  /** Institution id → "hub" or "outer", per lens (for the legend and tests). */
  placement: Record<LensId, Map<string, "hub" | "outer">>;
  /** The open centre: an ellipse around the origin with these semi-axes (0 when there is no hub). */
  hub: { rx: number; ry: number };
}

const byLens = <T>(of: (lens: LensId) => T) =>
  Object.fromEntries(LENS_IDS.map((lens) => [lens, of(lens)])) as Record<LensId, T>;

/** Builds the layout input from a snapshot (pure; usable in the browser, in Node and at compile time). */
export function layoutInputFromSnapshot(snap: Snapshot) {
  const sectors = snap.taxonomy
    .filter((t) => t.parentId === null)
    .map((t) => ({ id: t.id, label: t.label }));
  const sectorIds = new Set<string | null>(sectors.map((s) => s.id));
  const subsectors = snap.taxonomy
    .filter((t) => sectorIds.has(t.parentId))
    .map((t) => ({ id: t.id, sectorId: t.parentId!, label: t.label }));
  const companies = snap.organizations
    .filter((o) => o.scope === "universe")
    .map((o) => ({
      id: o.id,
      name: o.name,
      sectorId: o.segment.value?.sectorId ?? UNCLASSIFIED,
      subsectorId: o.segment.value?.id ?? UNCLASSIFIED,
      /** Documented-relationship prominence; more connected companies come first in their band. */
      weight: o.weight,
    }));
  if (companies.some((c) => c.sectorId === UNCLASSIFIED))
    sectors.push({ id: UNCLASSIFIED, label: "Not yet classified" });
  const companyIds = new Set(companies.map((c) => c.id));
  const names = new Map(snap.organizations.map((o) => [o.id, o.name]));
  const lenses = byLens((lens) => {
    const { institutionIds, edges } = snap.graph.lenses[lens];
    /** `related`: ids of the companies it has documented relationships with. */
    const institutions = new Map(
      institutionIds
        .filter((id) => !companyIds.has(id))
        .map((id) => [id, { id, name: names.get(id) ?? id, related: new Set<string>() }]),
    );
    for (const { source, target } of edges) {
      if (companyIds.has(target)) institutions.get(source)?.related.add(target);
      if (companyIds.has(source)) institutions.get(target)?.related.add(source);
    }
    return [...institutions.values()];
  });
  return { sectors, subsectors, companies, lenses };
}

interface SectorGroup {
  id: string;
  /** Caption width in world units; 0 = no caption row (single-subsector sectors). */
  caption: number;
  items: { id: string; width: number }[];
}

/**
 * One disc per sector. Each subsector is a band: a caption row, then its companies as [dot + name]
 * items in rows, most connected first (ties by name). The smallest disc that holds everything wins.
 * Returns where dots (by company) and captions (by subsector) go, relative to the disc's centre.
 */
export function packSector(groups: SectorGroup[]) {
  const itemWidth = (item: { width: number }) => DOT_R + 2 + LABEL_GAP + item.width;
  /** The rows of a disc of radius R from top to bottom (no items = caption row); null if too small. */
  const rowsIn = (R: number) => {
    const total = Math.max(1, Math.floor((2 * R) / ROW_H));
    const rows: { y: number; width: number; group: SectorGroup; items?: SectorGroup["items"] }[] =
      [];
    let k = 0;
    const y = () => (k + 0.5) * ROW_H - (total * ROW_H) / 2;
    const chord = () => {
      const edge = Math.abs(y()) + ROW_H / 2;
      return edge >= R ? 0 : 2 * Math.sqrt(R * R - edge * edge);
    };
    for (const group of groups) {
      if (group.caption) {
        while (k < total && chord() < group.caption) k++;
        rows.push({ y: y(), width: group.caption, group });
        k++;
      }
      for (let i = 0; i < group.items.length; k++) {
        if (k >= total) return null;
        const first = i;
        let used = 0;
        while (i < group.items.length && used + itemWidth(group.items[i]!) <= chord())
          used += itemWidth(group.items[i++]!) + ITEM_GAP;
        if (i > first)
          rows.push({ y: y(), width: used - ITEM_GAP, group, items: group.items.slice(first, i) });
      }
    }
    return rows;
  };
  const textLength = groups.reduce(
    (sum, g) => sum + g.caption + g.items.reduce((t, item) => t + itemWidth(item) + ITEM_GAP, 0),
    0,
  );
  let lo = Math.max(ROW_H / 2, Math.sqrt((textLength * ROW_H) / Math.PI) * 0.8);
  let hi = lo * 2 + Math.max(...groups.flatMap((g) => [g.caption, ...g.items.map(itemWidth)]));
  while (!rowsIn(hi)) hi *= 1.5;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (rowsIn(mid)) hi = mid;
    else lo = mid;
  }
  const rows = rowsIn(hi)!;
  const offsets = new Map<string, Vec2>();
  const captions = new Map<string, Vec2>();
  // Empty rows at the top or bottom would leave the band off-centre: centre what was used.
  const shift = -(rows[0]!.y + rows.at(-1)!.y) / 2;
  let r = ROW_H;
  for (const { width, group, items, ...row } of rows) {
    const y = row.y + shift;
    if (!items) captions.set(group.id, [0, y]);
    let x = -width / 2;
    for (const item of items ?? []) {
      offsets.set(item.id, [x + DOT_R + 2, y]);
      x += itemWidth(item) + ITEM_GAP;
    }
    r = Math.max(r, Math.hypot(width / 2, Math.abs(y) + ROW_H / 2));
  }
  return { offsets, captions, r };
}

interface Box {
  id: string;
  x: number;
  y: number;
  /** Extent left of / right of the node centre, and half height. */
  left: number;
  right: number;
  half: number;
}

/**
 * Pushes overlapping boxes apart along their smaller overlap; `constrain` runs after each pass.
 * Candidate pairs come from a sweep over the boxes sorted by left edge, so a pass costs about
 * n log n plus the overlaps, not n squared (1,000 institutions: 2 s before, see scene2d.test.ts).
 * Pair order is by original index, so results do not depend on the sweep.
 */
function relaxBoxes(boxes: Box[], iterations: number, constrain: (b: Box) => void) {
  const overlapX = (a: Box, b: Box) =>
    Math.min(a.x + a.right, b.x + b.right) - Math.max(a.x - a.left, b.x - b.left) + INST_MARGIN;
  const overlapY = (a: Box, b: Box) =>
    Math.min(a.y + a.half, b.y + b.half) - Math.max(a.y - a.half, b.y - b.half);
  const left = (i: number) => boxes[i]!.x - boxes[i]!.left;
  const sweep = [...boxes.keys()];
  for (let it = 0; it < iterations; it++) {
    sweep.sort((i, j) => left(i) - left(j) || i - j);
    const pairs: [number, number][] = [];
    sweep.forEach((i, k) => {
      const end = boxes[i]!.x + boxes[i]!.right + INST_MARGIN;
      for (let l = k + 1; l < sweep.length; l++) {
        const j = sweep[l]!;
        if (left(j) >= end) break;
        if (overlapY(boxes[i]!, boxes[j]!) > 0) pairs.push(i < j ? [i, j] : [j, i]);
      }
    });
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    let moved = false;
    for (const [i, j] of pairs) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      // Again: an earlier pair of this pass may already have separated them.
      const ox = overlapX(a, b);
      const oy = overlapY(a, b);
      if (ox <= 0 || oy <= 0) continue;
      moved = true;
      if (oy < ox) {
        const s = (a.y <= b.y ? -1 : 1) * (oy / 2 + 0.5);
        a.y += s;
        b.y -= s;
      } else {
        const aFirst = a.x + (a.right - a.left) / 2 <= b.x + (b.right - b.left) / 2;
        const s = (aFirst ? -1 : 1) * (ox / 2 + 0.5);
        a.x += s;
        b.x -= s;
      }
    }
    boxes.forEach(constrain);
    if (!moved) break;
  }
}

/** An ellipse (semi-axes a, b): its length, and the point `s` along it clockwise from the top. */
function ellipseWalker(a: number, b: number) {
  const N = 2048;
  const point = (j: number): Vec2 => {
    const t = -Math.PI / 2 + (j / N) * Math.PI * 2;
    return [Math.cos(t) * a, Math.sin(t) * b];
  };
  const pts = [point(0)];
  /** Length of the curve from the top to each point. */
  const cum = [0];
  for (let j = 1; j <= N; j++) {
    const [p, q] = [pts[j - 1]!, point(j)];
    pts.push(q);
    cum.push(cum[j - 1]! + Math.hypot(q[0] - p[0], q[1] - p[1]));
  }
  const perimeter = cum[N]!;
  const at = (distance: number): Vec2 => {
    const s = (distance + perimeter) % perimeter;
    const hi = cum.findIndex((c) => c > s);
    const [p, q] = [pts[hi - 1]!, pts[hi]!];
    const f = (s - cum[hi - 1]!) / (cum[hi]! - cum[hi - 1]!);
    return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
  };
  return { perimeter, at };
}

/** The mean of some points; the origin when there are none. */
const average = (points: Vec2[]): Vec2 => {
  const mean = (axis: 0 | 1) => points.reduce((s, p) => s + p[axis], 0) / (points.length || 1);
  return [mean(0), mean(1)];
};

/** Distance from the centre to an ellipse (semi-axes a, b) in the direction of angle t. */
const ellipseRadius = (a: number, b: number, t: number) =>
  1 / Math.sqrt((Math.cos(t) / a) ** 2 + (Math.sin(t) / b) ** 2);

export function computeLayout2D(input: LayoutInput): Layout2D {
  const captionWidth = (label: string) => estimateTextWidth(label.toUpperCase(), CAPTION_PX);

  // 1. One disc per sector; subsectors are bands in it, most connected companies first.
  const ranked = [...input.companies].sort(
    (a, b) => b.weight - a.weight || compareNames(a.name, b.name) || (a.id < b.id ? -1 : 1),
  );
  const bySub = groupBy(ranked, (c) => c.subsectorId);
  const shapes = input.sectors.flatMap((sector) => {
    // Companies classified at sector level only, if any, form their own band.
    const own = input.subsectors.filter((t) => t.sectorId === sector.id);
    const subs = [...own, sector].filter((t) => bySub.has(t.id));
    if (!subs.length) return [];
    const groups = subs.map((t) => ({
      id: t.id,
      caption: subs.length > 1 ? captionWidth(t.label) * 1.12 : 0,
      items: bySub.get(t.id)!.map((c) => ({ id: c.id, width: estimateTextWidth(c.name) })),
    }));
    return [{ sector, subs, packed: packSector(groups) }];
  });

  // 2. Hub size: room for the generalists of the busiest lens.
  const sectorOfCompany = new Map(input.companies.map((c) => [c.id, c.sectorId]));
  /** The sector that holds enough of an institution's companies; undefined for a generalist. */
  const homeSector = (related: Set<string>) => {
    const counts = new Map<string, number>();
    for (const c of related) {
      const s = sectorOfCompany.get(c)!;
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    const top = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    return top && top[1] / related.size >= SPECIALIST_SHARE ? top[0] : undefined;
  };
  const placed = byLens((lens) =>
    input.lenses[lens].map((inst) => ({
      ...inst,
      right: LABEL_GAP + INST_R + estimateTextWidth(inst.name),
      home: homeSector(inst.related),
    })),
  );
  const hubArea = Math.max(
    ...Object.values(placed).map((insts) =>
      insts
        .filter((inst) => inst.home === undefined)
        .reduce((area, inst) => area + (inst.right + INST_R + 24) * INST_H * 2.8, 0),
    ),
  );
  const hubR = hubArea > 0 ? Math.max(140, Math.sqrt(hubArea / Math.PI)) : 0;
  let hub = { rx: hubR * ASPECT, ry: hubR / ASPECT };

  // 3. Sector ring (an ellipse) around the hub, clockwise from the top.
  const rho = shapes.map((s) => s.packed.r + ROW_H); // + room for the sector caption
  const arcNeeded = rho.reduce((a, r) => a + 2 * r + SECTOR_GAP, 0);
  let R = arcNeeded / ellipseWalker(ASPECT, 1 / ASPECT).perimeter;
  let centres: Vec2[] = [];
  const clearOfOthers = ([x, y]: Vec2, i: number) =>
    (!hubR ||
      Math.hypot(x, y) - rho[i]! >= ellipseRadius(hub.rx, hub.ry, Math.atan2(y, x)) + RING_GAP) &&
    centres.every(
      (c, j) => j <= i || Math.hypot(x - c[0], y - c[1]) >= rho[i]! + rho[j]! + SECTOR_GAP * 0.5,
    );
  for (let attempt = 0; attempt < 80; attempt++) {
    const ring = ellipseWalker(R * ASPECT, R / ASPECT);
    const extra = (ring.perimeter - arcNeeded) / shapes.length;
    let cum = 0;
    centres = rho.map((r) => {
      const arc = 2 * r + SECTOR_GAP + extra;
      const middle = cum + arc / 2;
      cum += arc;
      return shapes.length === 1 ? [0, 0] : ring.at(middle);
    });
    if (centres.every(clearOfOthers)) break;
    R *= 1.03;
  }
  // The ring's size is usually set by its circumference, which leaves more open centre than the
  // generalists need: let the hub fill most of it, so their names have room at overview zoom.
  if (hubR && centres.length > 1) {
    const room = centres.map(
      ([x, y], i) =>
        (Math.hypot(x, y) - rho[i]! - RING_GAP) /
        ellipseRadius(ASPECT, 1 / ASPECT, Math.atan2(y, x)),
    );
    const grown = Math.max(hubR, Math.min(...room) * 0.92);
    hub = { rx: grown * ASPECT, ry: grown / ASPECT };
  }

  const positions = new Map<string, Vec2>();
  const sectors: Region[] = [];
  const subsectors: Region[] = [];
  const membership: Layout2D["membership"] = new Map();
  shapes.forEach(({ sector, subs, packed }, i) => {
    const [cx, cy] = centres[i]!;
    sectors.push({ id: sector.id, label: sector.label, x: cx, y: cy, r: packed.r });
    positions.set(`anchor:${sector.id}`, [cx, cy]);
    for (const { id, label } of subs) {
      const dots = bySub.get(id)!.map((c) => {
        const dot = packed.offsets.get(c.id)!;
        positions.set(c.id, [cx + dot[0], cy + dot[1]]);
        membership.set(c.id, [i, subsectors.length]);
        return dot;
      });
      const caption = packed.captions.get(id);
      // Without a caption row (one band only) the subsector anchor sits at the band's centre.
      const [ax, ay] = caption ?? average(dots);
      const [x, y] = [cx + ax, cy + ay];
      subsectors.push({ id, label, x, y, r: caption ? captionWidth(label) / 2 : 0 });
      positions.set(`subanchor:${id}`, [x, y]);
    }
  });

  // 4. Institutions, per lens.
  const [ringA, ringB] = [R * ASPECT, R / ASPECT];
  const rhoOf = new Map(shapes.map((s, i) => [s.sector.id, rho[i]!]));
  const inHub = (b: Box) => {
    const middle = (b.right - b.left) / 2;
    const ax = Math.max(10, hub.rx - (b.left + b.right) / 2);
    const ay = Math.max(10, hub.ry - b.half);
    const k = Math.sqrt(((b.x + middle) / ax) ** 2 + (b.y / ay) ** 2);
    if (k > 1) {
      b.x = (b.x + middle) / k - middle;
      b.y /= k;
    }
  };
  /** Outer institutions: never on top of a sector or its caption. */
  const clearOfSectors = (b: Box) => {
    const hits = (s: Region) => {
      const nx = Math.max(b.x - b.left, Math.min(s.x, b.x + b.right));
      const ny = Math.max(b.y - b.half, Math.min(s.y, b.y + b.half));
      return Math.hypot(nx - s.x, ny - s.y) < s.r + ROW_H + 10;
    };
    for (let guard = 0; guard < 80 && sectors.some(hits); guard++) {
      const d = Math.max(1e-6, Math.hypot(b.x, b.y));
      b.x += (b.x / d) * 8;
      b.y += (b.y / d) * 8;
    }
  };
  const institutions = byLens((lens) => {
    const generalists: Box[] = [];
    const specialists: Box[] = [];
    // Sorted by id: the layout must not depend on the order institutions arrive in.
    placed[lens].sort((p, q) => (p.id < q.id ? -1 : 1));
    for (const { id, right, related, home } of placed[lens]) {
      const at = [...related].map((c) => positions.get(c)).filter((p) => p !== undefined);
      const [x, y] = average(at);
      const box = { id, x, y, left: INST_R + 2, right, half: INST_H / 2 };
      if (home === undefined) generalists.push(box);
      else {
        // Out through the sector it specialises in, in the direction of its companies.
        const t = Math.atan2(y, x);
        const reach = ellipseRadius(ringA, ringB, t) + rhoOf.get(home)! + 30;
        box.x = Math.cos(t) * reach;
        box.y = Math.sin(t) * reach;
        specialists.push(box);
      }
    }
    // Generalists: barycentres (relative to the ring) scaled to fill the hub, then pushed apart.
    const spread = Math.max(1e-6, ...generalists.map((b) => Math.hypot(b.x / ringA, b.y / ringB)));
    for (const b of generalists) {
      b.x = ((b.x / ringA) * hub.rx * 0.7) / spread - (b.right - b.left) / 2;
      b.y = ((b.y / ringB) * hub.ry * 0.7) / spread;
    }
    // Fewer generalists than the hub was sized for (it fits the busiest lens): spread them over it
    // by pushing apart inflated boxes, so their names have room at overview zoom too.
    const boxArea = generalists.reduce((t, b) => t + (b.left + b.right) * b.half * 2, 0);
    const inflate = Math.min(
      4,
      Math.max(1, Math.sqrt((0.5 * Math.PI * hub.rx * hub.ry) / Math.max(1, boxArea))),
    );
    const inflated = generalists.map((b) => ({
      ...b,
      left: b.left * inflate,
      right: b.right * inflate,
      half: b.half * inflate,
    }));
    relaxBoxes(inflated, 500, inHub);
    generalists.forEach((b, i) => Object.assign(b, { x: inflated[i]!.x, y: inflated[i]!.y }));
    relaxBoxes(generalists, 100, inHub);
    specialists.forEach(clearOfSectors);
    relaxBoxes(specialists, 300, clearOfSectors);
    return new Map([...generalists, ...specialists].map((b): [string, Vec2] => [b.id, [b.x, b.y]]));
  });
  const placement = byLens<Map<string, "hub" | "outer">>(
    (lens) =>
      new Map(placed[lens].map(({ id, home }) => [id, home === undefined ? "hub" : "outer"])),
  );
  return { positions, institutions, sectors, subsectors, membership, placement, hub };
}
