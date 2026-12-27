import { ExplorerScene } from "../../src/graph/engine/ExplorerScene";
import { EdgeKind, NodeKind, type SceneEventMap } from "../../src/graph/engine/types";
import { generateData } from "./generate";
import "./style.css";

declare global {
  interface Window {
    /** What the browser measurements in tests/perf drive. */
    __bench: ReturnType<typeof start>;
  }
}

const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`#${id}`)!;
const status = element<HTMLOutputElement>("status");

// The settings live in the address: changing one reloads the page.
const params = new URLSearchParams(location.search);
const size = params.get("size") === "large" ? "large" : "small";
const mode = params.get("mode") === "all" ? "all" : "app";
const change = (name: string, value: string) => {
  params.set(name, value);
  location.search = params.toString();
};
for (const [name, value] of Object.entries({ size, mode })) {
  const select = element<HTMLSelectElement>(name);
  select.value = value;
  select.addEventListener("change", () => change(name, select.value));
}
const reduced = element<HTMLInputElement>("reduced");
reduced.checked =
  params.get("reduced") === "1" || matchMedia("(prefers-reduced-motion: reduce)").matches;
reduced.addEventListener("change", () => change("reduced", reduced.checked ? "1" : "0"));

function start() {
  const host = element("host");
  const data = generateData(size);
  const { nodes, edges } = data;
  const scene = new ExplorerScene(host, { reducedMotion: reduced.checked, labelBudget: 40 });
  const overview =
    mode === "app"
      ? Uint8Array.from(edges.kinds, (kind) => Number(kind === EdgeKind.Bundle))
      : null;

  const panel = element("panel");
  for (const event of ["pointerdown", "pointerup", "pointermove", "wheel"])
    panel.addEventListener(event, (e) => e.stopPropagation());
  const togglePanel = (open: boolean) => {
    panel.hidden = !open;
    element("panel-toggle").setAttribute("aria-pressed", String(open));
    const right = open ? panel.getBoundingClientRect().width : 0;
    scene.setViewportInsets({ top: 0, left: 0, bottom: 0, right });
  };
  const restoreOverview = () => {
    scene.setHighlight(null, null);
    scene.setEdgeVisibility(overview);
    scene.resetCamera();
  };
  const highlight = (index: number) => {
    const neighbours = new Set<number>();
    const eligible = edges.kinds.map((kind, e) => {
      if (mode === "app" && kind === EdgeKind.Bundle) return 0;
      const ends = [edges.source[e]!, edges.target[e]!];
      const at = ends.indexOf(index);
      if (at < 0) return 0;
      neighbours.add(ends[1 - at]!);
      return 1;
    });
    if (mode === "app") scene.setEdgeVisibility(eligible);
    scene.setHighlight(index, Uint32Array.from(neighbours));
    if (mode === "app" && nodes.kinds[index] === NodeKind.Investor)
      scene.frameNodes(Uint32Array.from([index, ...neighbours]));
  };

  const onPage = <P extends { x: number; y: number }>(p: P): P => {
    const { left, top } = host.getBoundingClientRect();
    return { ...p, x: p.x + left, y: p.y + top };
  };
  let monitor = 0;
  const bench = {
    scene,
    data,
    events: [] as {
      type: keyof SceneEventMap;
      payload: SceneEventMap[keyof SceneEventMap];
      at: number;
    }[],
    frameTimes: [] as number[],
    firstFrameAt: null as number | null,
    highlight,
    togglePanel,
    projectNode: (i: number) => onPage(scene.projectNode(i)),
    projectEdgeMidpoint: (i: number) => onPage(scene.projectEdgeMidpoint(i)),
    stopMonitoring: () => cancelAnimationFrame(monitor),
  };
  for (const type of [
    "nodeClick",
    "edgeClick",
    "backgroundClick",
    "hover",
    "labelOverflow",
    "contextLost",
    "contextRestored",
    "viewChange",
  ] as const)
    scene.on(type, (payload) => bench.events.push({ type, payload, at: performance.now() }));
  scene.on("nodeClick", ({ index }) => highlight(index));
  scene.on("backgroundClick", restoreOverview);

  scene.setDescription(
    `Synthetic ${size} network: ${nodes.count} nodes, ${edges.count} relationships. Drag to orbit. Use the application directory for keyboard exploration.`,
  );
  scene.setData(data);
  scene.setEdgeVisibility(overview);

  let lastFrame = 0;
  const sample = () => {
    const stats = scene.getStats();
    if (stats.framesRendered !== lastFrame) {
      lastFrame = stats.framesRendered;
      if (stats.lastRenderAt !== null) {
        bench.frameTimes.push(stats.lastRenderAt);
        bench.firstFrameAt ??= stats.lastRenderAt;
      }
      status.value = `${stats.visibleNodes.toLocaleString()} nodes · ${stats.visibleEdges.toLocaleString()} edges · ${stats.lastDrawCalls} draws · ${stats.visibleLabels} labels`;
    }
    monitor = requestAnimationFrame(sample);
  };
  monitor = requestAnimationFrame(sample);

  element("highlight").addEventListener("click", () =>
    highlight(nodes.kinds.indexOf(NodeKind.Investor)),
  );
  const filter = element("visibility");
  filter.addEventListener("click", () => {
    const filtered = filter.getAttribute("aria-pressed") !== "true";
    scene.setVisibility(filtered ? nodes.kinds.map((_, i) => Number(i % 2 === 0)) : null);
    filter.setAttribute("aria-pressed", String(filtered));
  });
  element("reset").addEventListener("click", restoreOverview);
  element("panel-toggle").addEventListener("click", () => {
    togglePanel(!!panel.hidden);
    scene.resetCamera();
  });
  const labels = element<HTMLInputElement>("labels");
  labels.addEventListener("change", () => scene.setLabelsEnabled(labels.checked));
  window.addEventListener(
    "pagehide",
    () => {
      bench.stopMonitoring();
      scene.dispose();
    },
    { once: true },
  );
  return bench;
}

try {
  window.__bench = start();
} catch (error) {
  status.value = error instanceof Error ? error.message : String(error);
  status.setAttribute("role", "alert");
}
