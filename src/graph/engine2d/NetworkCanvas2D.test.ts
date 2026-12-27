/**
 * What the 2D map does for the page: reporting clicks, hovers and zoom bands, and moving the camera
 * by pointer, wheel and keyboard. Runs on a stand-in canvas that records the text drawn on it; how
 * the map looks is covered by the browser tests.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EdgeKind, NodeKind, ZoomLevel, type SceneData, type SceneEventMap } from "../engine/types";
import { NetworkCanvas2D } from "./NetworkCanvas2D";

/** One sector around the origin with two companies in one band, and one investor to its left. */
const data = (ids = ["co_a", "co_b", "inv", "anchor:s"]): SceneData => {
  const nodes: Record<string, [string, number, number, number]> = {
    co_a: ["Alpha", NodeKind.Company, 0, 0],
    co_b: ["Bravo", NodeKind.Company, 0, 60],
    inv: ["Capital", NodeKind.Investor, -400, 0],
    "anchor:s": ["Space", NodeKind.Anchor, 0, 30],
  };
  const at = (id: string) => ids.indexOf(id);
  return {
    nodes: {
      count: ids.length,
      ids,
      labels: ids.map((id) => nodes[id]![0]),
      kinds: Uint8Array.from(ids, (id) => nodes[id]![1]),
      positions: Float32Array.from(ids.flatMap((id) => [nodes[id]![2], nodes[id]![3], 0])),
    },
    edges: {
      count: 1,
      source: Uint32Array.of(at("inv")),
      target: Uint32Array.of(at("co_a")),
      kinds: Uint8Array.of(EdgeKind.Capital),
      styles: Uint8Array.of(0),
      weight: Uint16Array.of(1),
    },
  };
};
const context = {
  sectors: [{ id: "s", label: "Space", x: 0, y: 30, r: 100 }],
  subsectors: [{ id: "t", label: "Launch", x: 0, y: -40, r: 30 }],
  membership: new Map<string, [number, number]>([
    ["co_a", [0, 0]],
    ["co_b", [0, 0]],
  ]),
  hub: { x: 0, y: 0, rx: 0, ry: 0 },
  hubLabel: null,
} as unknown as Parameters<NetworkCanvas2D["setContext"]>[0];

let frames: ((time: number) => void)[] = [];
let now = 0;
let texts: { text: string; x: number; y: number }[] = [];
let handlers: Record<string, (event: object) => void> = {};
let map: NetworkCanvas2D;
let events: [string, unknown][] = [];

/** Runs animation frames until the map comes to rest. */
function settle() {
  for (let k = 0; frames.length && k < 200; k++) {
    now += 16;
    texts = [];
    for (const f of frames.splice(0)) f(now);
  }
  expect(frames).toHaveLength(0);
}
const send = (type: string, x: number, y: number, more: object = {}) =>
  handlers[type]!({
    ...{ clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, deltaMode: 0 },
    preventDefault() {},
    ...more,
  });
const click = (x: number, y: number) => {
  events = [];
  send("pointerdown", x, y);
  send("pointerup", x, y);
  settle();
  return events.filter(([type]) => type !== "hover");
};
const press = (key: string) => {
  send("keydown", 0, 0, { key });
  settle();
};
const engine = () =>
  map as unknown as {
    data: SceneData;
    positions: Float32Array;
    toScreen(x: number, y: number): [number, number];
  };
const screen = (id: string) => {
  const { data, positions } = engine();
  const i = data.nodes.ids.indexOf(id);
  return engine().toScreen(positions[i * 3]!, positions[i * 3 + 1]!);
};
const caption = (text: string) => texts.find((t) => t.text === text)!;

beforeEach(() => {
  frames = [];
  handlers = {};
  events = [];
  const drawing = new Proxy({} as Record<string, unknown>, {
    get: (own, key: string) =>
      own[key] ??
      (key === "measureText"
        ? (text: string) => ({ width: text.length * 7 })
        : key === "fillText"
          ? (text: string, x: number, y: number) => texts.push({ text, x, y })
          : () => {}),
  });
  const canvas = {
    style: {},
    getContext: () => drawing,
    setAttribute() {},
    addEventListener: (type: string, f: (event: object) => void) => (handlers[type] = f),
    removeEventListener: (type: string) => delete handlers[type],
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
    remove() {},
  };
  vi.stubGlobal("document", { createElement: () => canvas, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal("window", {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal("getComputedStyle", () => ({
    position: "absolute",
    getPropertyValue: () => "#8391a0",
  }));
  vi.stubGlobal("requestAnimationFrame", (f: (time: number) => void) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const host = { clientWidth: 1000, clientHeight: 800, style: {}, appendChild() {} };
  map = new NetworkCanvas2D(host as unknown as HTMLElement, { labelBudget: 240 });
  for (const type of ["nodeClick", "edgeClick", "backgroundClick", "hover", "viewChange"] as const)
    map.on(type, (e: SceneEventMap[typeof type]) => events.push([type, e]));
  map.setContext(context);
  map.setData(data());
  settle();
});
afterEach(() => {
  map.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reports the zoom band on the first frame, then only when it changes", () => {
  const bands = () =>
    events.filter(([type]) => type === "viewChange").map(([, e]) => (e as { level: number }).level);
  expect(bands()).toEqual([ZoomLevel.Detail]);
  // A wide scene, so that the whole range of zoom bands can be reached.
  const wide = data();
  wide.nodes.positions[6] = -3000;
  map.setData(wide);
  settle();
  map.resetCamera();
  settle();
  events = [];
  // 0.65 and 0.4 are inside the margins that keep a band from flickering.
  const { Overview, Region, Detail } = ZoomLevel;
  const steps = [
    [0.5, Region],
    [0.4, Region],
    [0.3, Overview],
    [0.4, Overview],
    [0.75, Detail],
    [0.65, Detail],
    [0.6, Region],
  ] as const;
  for (const [scale, level] of steps) {
    map.zoomBy(scale / map.getView().scale);
    settle();
    expect(map.getView()).toMatchObject({ level });
  }
  // The animated zoom from 0.4 to 0.75 passes through the middle band.
  expect(bands()).toEqual([Region, Overview, Region, Detail, Region]);
});

it("quick clicks on a zoom button add up", () => {
  const { scale } = map.getView();
  map.zoomBy(1.3);
  now += 16;
  for (const f of frames.splice(0)) f(now);
  map.zoomBy(1.3);
  settle();
  expect(map.getView().scale).toBeCloseTo(scale * 1.3 ** 2);
});

it("reports clicks on a node, a name, a line and empty space", () => {
  const [x, y] = screen("co_a");
  expect(click(x, y)).toEqual([["nodeClick", { index: 0 }]]);
  const name = caption("Capital");
  expect(click(name.x + 5, name.y)).toEqual([["nodeClick", { index: 2 }]]);
  // The line runs from the investor to the company, bent through the edge of the company's sector.
  const line = engine().toScreen(-168, 11);
  expect(click(...line)).toEqual([["edgeClick", { candidates: [0] }]]);
  expect(click(500, 795)).toEqual([["backgroundClick", {}]]);
  map.setEdgeVisibility(Uint8Array.of(0));
  settle();
  expect(click(...line)).toEqual([["backgroundClick", {}]]);
});

it("a caption selects its sector, or frames its band when the scene has no node for it", () => {
  const sector = caption("Space");
  expect(click(sector.x, sector.y)).toEqual([["nodeClick", { index: 3 }]]);
  map.zoomBy(0.8 / map.getView().scale);
  settle();
  const before = map.getView().scale;
  const band = caption("LAUNCH");
  expect(click(band.x, band.y)).toEqual([]);
  expect(map.getView().scale).toBeGreaterThan(before);
});

it("hidden nodes and lines are not drawn, named, counted or clickable", () => {
  const [x, y] = screen("co_a");
  map.setVisibility(Uint8Array.of(0, 1, 1, 1));
  settle();
  expect(texts.map((t) => t.text)).not.toContain("Alpha");
  expect(map.getStats().visibleEdges).toBe(0);
  expect(click(x, y)).toEqual([["backgroundClick", {}]]);
  expect(() => map.setVisibility(Uint8Array.of(1))).toThrow(RangeError);
  expect(() => map.setEdgeVisibility(Uint8Array.of(1, 1))).toThrow(RangeError);
  expect(() => map.setHighlight(4, null)).toThrow(RangeError);
  map.setLabelsEnabled(false);
  settle();
  expect(map.getStats().visibleLabels).toBe(0);
});

it("drags pan, and a drag is not a click; hover is reported once", () => {
  const [x, y] = screen("co_a");
  events = [];
  send("pointermove", x, y);
  send("pointermove", x + 1, y);
  expect(events).toEqual([["hover", { index: 0 }]]);
  send("pointerdown", x, y);
  send("pointermove", x + 50, y - 30);
  send("pointerup", x + 50, y - 30);
  settle();
  expect(events).toHaveLength(1);
  expect(screen("co_a").map(Math.round)).toEqual([x + 50, y - 30].map(Math.round));
  send("pointerleave", 0, 0);
  expect(events.at(-1)).toEqual(["hover", { index: null }]);
});

it("a drag that stops a reset keeps the zoom it stopped at", () => {
  const wide = data();
  wide.nodes.positions[6] = -9000;
  map.setData(wide);
  settle();
  map.resetCamera();
  settle();
  map.zoomBy(0.5);
  settle();
  map.setVisibility(Uint8Array.of(1, 0, 0, 0));
  map.resetCamera();
  now += 16;
  for (const f of frames.splice(0)) f(now);
  send("pointerdown", 500, 700);
  const { scale, overviewScale } = map.getView();
  expect(scale).toBeLessThan(overviewScale * 0.5);
  send("pointermove", 510, 700);
  expect(map.getView().scale).toBe(scale);
  send("pointerup", 510, 700);
});

it("two fingers pinch and pan; a third finger pans without zooming", () => {
  const finger = (type: string, pointerId: number, x: number, y: number) => {
    send(type, x, y, { pointerId, pointerType: "touch" });
    settle();
  };
  const { scale } = map.getView();
  finger("pointerdown", 1, 400, 400);
  finger("pointerdown", 2, 600, 400);
  finger("pointermove", 2, 640, 400);
  expect(map.getView().scale).toBeCloseTo(scale * 1.2);
  const before = map.getView();
  finger("pointerdown", 3, 500, 600);
  finger("pointermove", 3, 500, 630);
  expect(map.getView()).toMatchObject({ scale: before.scale, cx: expect.closeTo(before.cx) });
  expect(map.getView().cy).toBeCloseTo(before.cy - 30 / before.scale);
  finger("pointermove", 1, 100, 100);
  expect(map.getView().cy).toBeCloseTo(before.cy - 30 / before.scale);
});

it("draws in its own colours when the page has no colour tokens", () => {
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  const bare = new NetworkCanvas2D(
    { clientWidth: 1, clientHeight: 1, style: {}, appendChild() {} } as unknown as HTMLElement,
    { labelBudget: 0 },
  );
  expect(bare).toMatchObject({ colors: { accent: "#8fc3ea" } });
  expect(Object.values((bare as unknown as { colors: object }).colors).flat()).not.toContain("");
  bare.dispose();
});

it("wheel, double click and keys zoom and pan; the wheel keeps the point under it still", () => {
  const [x, y] = screen("co_a");
  const start = map.getView().scale;
  send("wheel", x, y, { deltaY: 200 });
  settle();
  expect(map.getView().scale).toBeCloseTo(start * Math.exp(-0.36));
  expect(screen("co_a")).toEqual([expect.closeTo(x), expect.closeTo(y)]);
  send("wheel", x, y, { deltaY: -200 / 16, deltaMode: 1 });
  settle();
  expect(map.getView().scale).toBeCloseTo(start);
  send("dblclick", 5, 700, { shiftKey: true });
  settle();
  expect(map.getView().scale).toBeCloseTo(start / 2);
  const { cx, cy, scale } = map.getView();
  press("ArrowRight");
  press("ArrowUp");
  expect(map.getView()).toMatchObject({ cx: cx + 80 / scale, cy: cy - 80 / scale });
  press("+");
  expect(map.getView().scale).toBeCloseTo(scale * 1.3);
  press("0");
  expect(map.getView().scale).toBeCloseTo(start);
  events = [];
  press("Escape");
  expect(events).toEqual([["backgroundClick", {}]]);
});

it("new data keeps the selection by id and glides nodes to their new places", () => {
  map.setHighlight(1, Uint32Array.of(2));
  settle();
  map.setData(data(["inv", "co_b", "co_a", "anchor:s"]));
  expect(map).toMatchObject({ selected: 1, related: new Set([0]) });
  const moved = data();
  moved.nodes.positions[0] = 80;
  map.setData(moved);
  expect(screen("co_a")[0]).toBeLessThan(screen("anchor:s")[0] + 1);
  settle();
  expect(engine().positions[0]).toBe(80);
});

it("frames nodes in the uncovered part of the map, never blown up past reading size", () => {
  map.setViewportInsets({ top: 0, right: 400, bottom: 0, left: 0 });
  map.frameNodes(Uint32Array.of(0, 1));
  settle();
  expect(map.getView().scale).toBe(1.25);
  expect(screen("co_a")[0]).toBeLessThan(600);
  map.focusNode(1);
  settle();
  expect(screen("co_b")[1]).toBeCloseTo(400);
  expect(map.isExploring()).toBe(map.getView().scale > map.getView().overviewScale * 1.2);
});
