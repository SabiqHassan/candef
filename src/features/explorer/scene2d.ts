/**
 * Glue between the shared lens scene (src/features/explorer/sceneData.ts) and the 2D renderer.
 * The 2D view receives the very same scene (ids, edges, masks, selection); only the positions are
 * swapped for the 2D layout. Nothing is added, merged or dropped.
 */
import type { SnapshotIndex } from "../../domain";
import type { LensScene } from "./sceneData";
import {
  computeLayout2D,
  layoutInputFromSnapshot,
  type Layout2D,
  type LensId,
} from "../../graph/engine2d/layout2d";
import type { MapContext } from "../../graph/engine2d/NetworkCanvas2D";

const cache = new WeakMap<SnapshotIndex, Layout2D>();

/** The 2D layout for a snapshot, computed once per snapshot. */
export function prepare2D(ix: SnapshotIndex): Layout2D {
  const layout = cache.get(ix) ?? computeLayout2D(layoutInputFromSnapshot(ix.snap));
  cache.set(ix, layout);
  return layout;
}

/** Same scene, 2D positions (the layout places every id; tested on the stress data). */
export function sceneFor2D(scene: LensScene, layout: Layout2D): LensScene {
  const positions = Float32Array.from(
    scene.ids.flatMap((id) => {
      const [x, y] = layout.positions.get(id) ?? layout.institutions[scene.lens].get(id) ?? [0, 0];
      return [x, y, 0];
    }),
  );
  return { ...scene, data: { ...scene.data, nodes: { ...scene.data.nodes, positions } } };
}

const HUB_LABEL: Record<LensId, string> = {
  capital: "Investors across several sectors",
  contracts: "Bodies across several sectors",
  industry: "Across several sectors",
};

export function mapContext(layout: Layout2D, lens: LensId): MapContext {
  const hubUsed = [...layout.placement[lens].values()].includes("hub");
  return { ...layout, hubLabel: hubUsed ? HUB_LABEL[lens] : null };
}
