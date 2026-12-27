/**
 * The flat 2D map of the same network. Two deliberate differences from 3D, both about keeping the
 * user's place:
 * - On mount, a current selection is framed (a mode switch keeps the user where they were).
 * - On a lens switch, a zoomed-in view is kept: companies never move between lenses here.
 */
import { useEffect } from "react";
import { NodeKind } from "../../graph/engine/types";
import { NetworkCanvas2D } from "../../graph/engine2d/NetworkCanvas2D";
import { EngineView, type EngineAdapter, type GraphViewProps } from "./EngineView";

declare global {
  interface Window {
    /** Prototype diagnostics for browser tests (never in production code). */
    __candef2d?: NetworkCanvas2D;
  }
}

const adapter: EngineAdapter<NetworkCanvas2D> = {
  testId: "graph-host-2d",
  create: (host) => (window.__candef2d = new NetworkCanvas2D(host, { labelBudget: 240 })),
  failure: () => "The 2D view could not start.",
  show(engine, { scene, context, insets, nodeMask, edgeMask, selected, related }, previousLens) {
    // Insets first, so the very first framing already avoids the panels and toolbars.
    engine.setViewportInsets(insets);
    if (context) engine.setContext(context);
    engine.setData(scene.data);
    engine.setVisibility(nodeMask);
    engine.setEdgeVisibility(edgeMask);
    engine.setHighlight(selected, related);
    if (previousLens === null && selected !== null) {
      if (scene.data.nodes.kinds[selected] === NodeKind.Company) engine.focusNode(selected);
      else engine.frameNodes(Uint32Array.from([selected, ...(related ?? [])]));
    } else if (previousLens === null || (previousLens !== scene.lens && !engine.isExploring()))
      engine.resetCamera();
  },
  runsPendingCommand: false,
};

export function GraphView2D(props: GraphViewProps) {
  useEffect(() => () => void delete window.__candef2d, []);
  return <EngineView adapter={adapter} props={props} />;
}
