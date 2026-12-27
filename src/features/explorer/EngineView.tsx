/**
 * Thin React wrapper around a framework-agnostic network engine, 3D or 2D (ARCHITECTURE §4).
 * Mounts once; forwards prop changes as cheap engine calls; reports engine events upward.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import type { NetworkScene } from "../../graph/engine/NetworkScene";
import type { EdgeClickEvent, ViewportInsets, ZoomLevel } from "../../graph/engine/types";
import type { MapContext } from "../../graph/engine2d/NetworkCanvas2D";
import type { LensScene } from "./sceneData";

export interface GraphViewProps {
  scene: LensScene;
  /** 2D only: the sector map behind the network. */
  context?: MapContext;
  nodeMask: Uint8Array;
  edgeMask: Uint8Array;
  selected: number | null;
  related: Uint32Array | null;
  insets: ViewportInsets;
  labels: boolean;
  description: string;
  /** Increment the nonce to request an action; the value change is the trigger. */
  command: {
    kind: "reset" | "zoomIn" | "zoomOut" | "focus" | "frame";
    nodes?: Uint32Array;
    /** Waits until this node is the selection and its details cover their part of the map. */
    after?: number;
    nonce: number;
  };
  onNode: (index: number) => void;
  onEdges: (e: EdgeClickEvent) => void;
  onBackground: () => void;
  onZoom: (level: ZoomLevel) => void;
  onUnavailable: (reason: string) => void;
}

/** What differs between the engines. */
export interface EngineAdapter<Engine extends NetworkScene> {
  testId: string;
  create: (host: HTMLElement) => Engine;
  /** Why the engine could not start, for the visitor. */
  failure: (error: unknown) => string;
  /** Shows a scene; `previousLens` is null for an engine that has not shown anything yet. */
  show: (engine: Engine, props: GraphViewProps, previousLens: string | null) => void;
  /** Whether a command issued before this view existed is carried out when it starts. */
  runsPendingCommand: boolean;
}

export function EngineView<Engine extends NetworkScene>({
  adapter,
  props,
}: {
  adapter: EngineAdapter<Engine>;
  props: GraphViewProps;
}) {
  const host = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const shownLens = useRef<string | null>(null);
  // Keep the latest props for engine callbacks without re-subscribing.
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    let engine: Engine;
    try {
      engine = adapter.create(host.current!);
    } catch (e) {
      latest.current.onUnavailable(adapter.failure(e));
      return;
    }
    engineRef.current = engine;
    shownLens.current = null;
    engine.on("nodeClick", (e) => latest.current.onNode(e.index));
    engine.on("edgeClick", (e) => latest.current.onEdges(e));
    engine.on("backgroundClick", () => latest.current.onBackground());
    engine.on("viewChange", (e) => latest.current.onZoom(e.level));
    engine.on("contextLost", () => latest.current.onUnavailable("The graphics context was lost."));
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [adapter]);

  // Data first, then insets (a new selection is panned into the uncovered area), masks and highlight.
  const { scene, context, nodeMask, edgeMask, selected, related, labels, description } = props;
  useEffect(() => {
    if (!engineRef.current) return;
    adapter.show(engineRef.current, latest.current, shownLens.current);
    shownLens.current = scene.lens;
  }, [adapter, scene, context]);
  useEffect(() => engineRef.current?.setVisibility(nodeMask), [nodeMask]);
  useEffect(() => engineRef.current?.setEdgeVisibility(edgeMask), [edgeMask]);
  const { top, right, bottom, left, sheet, controls } = props.insets;
  useEffect(
    () => engineRef.current?.setViewportInsets({ top, right, bottom, left, sheet, controls }),
    [top, right, bottom, left, sheet, controls],
  );
  useEffect(() => engineRef.current?.setHighlight(selected, related), [selected, related]);
  useEffect(() => engineRef.current?.setLabelsEnabled(labels), [labels]);
  useEffect(() => engineRef.current?.setDescription(description), [description]);

  const { nonce } = props.command;
  const handled = useRef(adapter.runsPendingCommand ? 0 : nonce);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || nonce === handled.current) return;
    const { command, selected: focus } = latest.current;
    if (command.after !== undefined && command.after !== focus) return;
    handled.current = nonce;
    if (command.kind === "reset") engine.resetCamera();
    else if (command.kind === "zoomIn") engine.zoomBy(1.3);
    else if (command.kind === "zoomOut") engine.zoomBy(1 / 1.3);
    else if (command.kind === "focus" && focus !== null) engine.focusNode(focus);
    else if (command.kind === "frame" && command.nodes) engine.frameNodes(command.nodes);
  }, [nonce, selected]);

  return <div ref={host} className="graph-host" data-testid={adapter.testId} />;
}
