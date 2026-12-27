/** The 3D constellation (three.js). Loaded on demand by graphLoader.ts. */
import { ExplorerScene, WebGLUnavailableError } from "../../graph/engine/ExplorerScene";
import { EngineView, type EngineAdapter, type GraphViewProps } from "./EngineView";

const adapter: EngineAdapter<ExplorerScene> = {
  testId: "graph-host",
  create: (host) => new ExplorerScene(host, { labelBudget: 44 }),
  failure: (e) =>
    e instanceof WebGLUnavailableError
      ? "3D rendering is not available on this device."
      : "The 3D view could not start.",
  show(engine, { scene, nodeMask, edgeMask }, previousLens) {
    engine.setData(scene.data);
    engine.setVisibility(nodeMask);
    engine.setEdgeVisibility(edgeMask);
    // Only a lens change moves the camera: moving the time filter rebuilds the scene in place so
    // the user keeps their view.
    if (previousLens !== scene.lens) engine.resetCamera();
  },
  runsPendingCommand: true,
};

export const GraphView = (props: GraphViewProps) => <EngineView adapter={adapter} props={props} />;
