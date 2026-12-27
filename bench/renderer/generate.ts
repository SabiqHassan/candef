import { EdgeKind, EdgeStyle, NodeKind, type SceneData } from "../../src/graph/engine/types";

const SECTORS = 10;

/** A reproducible synthetic network: companies around ten sectors, institutions on an outer shell. */
export function generateData(size: "small" | "large"): SceneData {
  let state = 20261012;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const [companies, institutions, edgeCount] =
    size === "large" ? ([3000, 300, 15000] as const) : ([100, 20, 400] as const);
  const firstSector = companies + institutions;
  const count = firstSector + SECTORS;

  const labels: string[] = [];
  const kinds = new Uint8Array(count);
  const positions = new Float32Array(count * 3);
  const addNode = (kind: number, label: string, position: number[]) => {
    const i = labels.push(label) - 1;
    kinds[i] = kind;
    positions.set(position, i * 3);
  };
  const numbered = (name: string, i: number, digits: number) =>
    `${name} ${String(i + 1).padStart(digits, "0")}`;
  const sectorCenter = (sector: number) => {
    const angle = (sector * Math.PI * 2) / SECTORS;
    return [Math.cos(angle) * 105, Math.sin(angle) * 75, ((sector % 3) - 1) * 25] as const;
  };
  for (let i = 0; i < companies; i++) {
    const [x, y, z] = sectorCenter(i % SECTORS);
    const azimuth = random() * Math.PI * 2;
    const radius = 48 * Math.cbrt(random());
    const depth = (random() * 2 - 1) * radius;
    const radial = Math.sqrt(radius * radius - depth * depth);
    addNode(NodeKind.Company, numbered("Company", i, 4), [
      x + Math.cos(azimuth) * radial,
      y + Math.sin(azimuth) * radial,
      z + depth,
    ]);
  }
  for (let i = 0; i < institutions; i++) {
    const y = 1 - (2 * (i + 0.5)) / institutions;
    const r = Math.sqrt(1 - y * y);
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    addNode(NodeKind.Investor + (i % 3), numbered("Institution", i, 3), [
      240 * Math.cos(angle) * r,
      180 * y,
      200 * Math.sin(angle) * r,
    ]);
  }
  for (let i = 0; i < SECTORS; i++)
    addNode(NodeKind.Anchor, numbered("Sector", i, 2), [...sectorCenter(i)]);
  // Deliberate coincident and near-coincident segments in empty space for chooser testing.
  positions.set([-85, -140, 75, 85, -140, 75, -85, -140.3, 74.8, 85, -140.3, 74.8]);

  const edges = Array.from({ length: edgeCount }, (_, e) => {
    const chooser = [
      [0, 1],
      [0, 1],
      [2, 3],
    ][e];
    const source = chooser?.[0] ?? companies + Math.floor(random() * institutions);
    const target = chooser?.[1] ?? Math.floor(random() * companies);
    const capital = chooser || kinds[source] === NodeKind.Investor;
    return {
      source,
      target,
      kind: (capital ? EdgeKind.Capital : EdgeKind.Agreement) as number,
      style: (e % 4 === 0 ? EdgeStyle.Dashed : EdgeStyle.Solid) as number,
      weight: 1 + Math.floor(random() * 24),
    };
  });
  // Reserve enough slots for every investor-sector pair while retaining the exact stress workload.
  const recordCount = edgeCount - Math.ceil(institutions / 3) * SECTORS;
  const bundles = new Map<string, (typeof edges)[number]>();
  for (const { source, target, kind, style, weight } of edges.slice(3, recordCount)) {
    if (kind !== EdgeKind.Capital) continue;
    const sector = firstSector + (target % SECTORS);
    const key = `${source}:${sector}`;
    const bundle = bundles.get(key) ?? {
      source,
      target: sector,
      kind: EdgeKind.Bundle,
      style: EdgeStyle.Solid,
      weight: 0,
    };
    bundle.weight += weight;
    if (style === EdgeStyle.Dashed) bundle.style = style;
    bundles.set(key, bundle);
  }
  edges.splice(recordCount, bundles.size, ...bundles.values());
  // Unused slots in the smaller fixture remain agreement records, outside the Capital overview.
  for (const edge of edges.slice(recordCount + bundles.size))
    Object.assign(edge, { source: companies + 1, kind: EdgeKind.Agreement });

  const degree = new Uint32Array(count);
  for (const { source, target } of edges) {
    degree[source]!++;
    degree[target]!++;
  }
  return {
    nodes: {
      count,
      ids: labels.map((_, i) => `synthetic-${i}`),
      labels,
      kinds,
      positions,
      weights: Float32Array.from(degree, (n, i) =>
        Math.min(3, Math.max(0.5, Math.sqrt(n / (kinds[i] === NodeKind.Company ? 8 : 50)))),
      ),
    },
    edges: {
      count: edgeCount,
      source: Uint32Array.from(edges, (e) => e.source),
      target: Uint32Array.from(edges, (e) => e.target),
      kinds: Uint8Array.from(edges, (e) => e.kind),
      styles: Uint8Array.from(edges, (e) => e.style),
      weight: Uint16Array.from(edges, (e) => e.weight),
    },
  };
}
