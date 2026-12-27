import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { edgePoint, validateData } from "./buffers";
import { GpuBatches } from "./gpu";
import { inside } from "./labels";
import { clipSegment, edgeCandidates, nearestScreenPoint } from "./math";
import type { ProjectedSegment } from "./math";
import { DRAG_PX, EDGE_PICK_PX, EMPTY_SCENE, NetworkScene, NODE_SNAP_PX } from "./NetworkScene";
import { EdgeKind, NodeKind, ZoomLevel } from "./types";
import type { SceneData, SceneOptions } from "./types";

/** OrbitControls damping per frame at 60 fps; other frame rates are scaled to match in time. */
const DAMPING_AT_60FPS = 0.25;
const FRAME_60FPS_MS = 1000 / 60;
const CAMERA_TWEEN_MS = 520;
/** Zoom is the overview's camera distance divided by the current one. */
const ZOOM_BANDS = {
  regionIn: 1 / 0.62,
  regionOut: 1 / 0.72,
  detailIn: 1 / 0.28,
  detailOut: 1 / 0.36,
};
const LABEL_FONT = '12px "IBM Plex Sans",Arial,sans-serif';
/** From a node's centre to its name, in CSS pixels. */
const LABEL_GAP = 7;

export class WebGLUnavailableError extends Error {
  constructor(cause: unknown) {
    super("WebGL2 is unavailable; use list mode.", { cause });
    this.name = "WebGLUnavailableError";
  }
}

/** The network in 3D (three.js), with names as DOM elements over the canvas. */
export class ExplorerScene extends NetworkScene {
  private readonly renderer: T.WebGLRenderer;
  private readonly world = new T.Scene();
  private readonly camera = new T.PerspectiveCamera(42);
  private readonly controls: OrbitControls;
  private batches = new GpuBatches(this.world, EMPTY_SCENE);
  /** One element per name in the budget, reused from frame to frame. */
  private readonly labels: HTMLElement[];
  protected override readonly glideMs = 280;
  private overviewDistance = 350;
  /** Where the camera and what it looks at end up when the current animation is over. */
  private goal = { position: new T.Vector3(), target: new T.Vector3() };
  private lastFrameTime: number | null = null;
  /** The pressed pointer, how far it has moved, and the node whose name it pressed. */
  private down: { x: number; y: number; id: number; moved: number; label: number | null } | null =
    null;

  private readonly cameraMoved = () => this.invalidate();

  constructor(host: HTMLElement, options: SceneOptions) {
    const canvas = document.createElement("canvas");
    let renderer: T.WebGLRenderer;
    try {
      const context = canvas.getContext("webgl2", {
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
      if (!context) throw new Error("No WebGL2 context.");
      renderer = new T.WebGLRenderer({ canvas, context, alpha: true });
    } catch (cause) {
      throw new WebGLUnavailableError(cause);
    }
    super(host, canvas, host, LABEL_FONT, options);
    this.renderer = renderer;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.camera.position.z = this.overviewDistance;
    // The controls listen on the host, not the canvas, so drags that start on a name still orbit.
    this.controls = new OrbitControls(this.camera, host);
    this.controls.enableDamping = !this.reduced;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 8000;
    this.controls.addEventListener("change", this.cameraMoved);
    this.controls.addEventListener("start", this.stopCamera);
    this.labels = Array.from({ length: options.labelBudget }, () => {
      const label = document.createElement("div");
      label.className = "explorer-label";
      label.setAttribute("aria-hidden", "true");
      label.style.cssText = `position:absolute;left:0;top:0;display:none;box-sizing:border-box;white-space:nowrap;font:${LABEL_FONT};line-height:20px;padding:0 4px;color:#c5d3df;background:#080c10;pointer-events:auto;cursor:pointer`;
      return host.appendChild(label);
    });
    this.listen(host, {
      pointerdown: this.pointerDown,
      pointermove: this.pointerMove,
      pointerup: this.pointerUp,
      pointercancel: () => {
        this.down = null;
        this.setHover(null);
      },
      pointerleave: () => this.down || this.setHover(null),
      wheel: this.forget,
    });
    this.listen(canvas, {
      webglcontextlost: () => {
        this.scheduler.suspend();
        if (this.down && host.hasPointerCapture(this.down.id))
          host.releasePointerCapture(this.down.id);
        this.down = null;
        this.labels.forEach((label) => (label.style.display = "none"));
        this.stats.visibleLabels = 0;
        this.emit("contextLost", {});
      },
      // Three.js has already prepared the new context: its own listener was registered first.
      webglcontextrestored: () => {
        this.scheduler.resume();
        this.emit("contextRestored", {});
      },
    });
    this.start();
  }

  override setData(data: SceneData): void {
    validateData(data);
    const first = this.data.nodes.count === 0;
    super.setData(data);
    this.batches.dispose();
    this.batches = new GpuBatches(this.world, data);
    if (first) this.resetCamera();
  }
  override setHighlight(selected: number | null, related: Uint32Array | null): void {
    const changed = selected !== this.selected;
    super.setHighlight(selected, related);
    if (!changed || selected === null || !this.isVisible(selected) || !this.insets.sheet) return;
    // On a phone the details cover most of the map: a selection they hide moves to the middle of
    // the rest, seen from the same side and distance.
    this.aim();
    const { position, target } = this.pose();
    const camera = this.camera.clone();
    camera.position.copy(position);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    const { x, y, z } = this.onScreen(this.positions, selected, camera);
    if (Math.abs(z) <= 1 && inside(x, y, this.view)) return;
    this.panTo(selected);
  }
  override getStats() {
    return {
      ...super.getStats(),
      visibleNodes: this.batches.visibleNodes,
      lastDrawCalls: this.renderer.info.render.calls,
    };
  }
  override dispose(): void {
    super.dispose();
    // The controls leave a key listener on the document when the host is already off the page.
    // Without these two lines it would keep this whole scene in memory.
    this.controls.removeEventListener("change", this.cameraMoved);
    this.controls.removeEventListener("start", this.stopCamera);
    this.controls.dispose();
    this.batches.dispose();
    this.renderer.dispose();
    this.labels.forEach((label) => label.remove());
  }

  // ---- Camera -------------------------------------------------------------------------------

  /** Direction from what the camera looks at to the camera. */
  private direction(): T.Vector3 {
    return this.camera.position.clone().sub(this.controls.target).normalize();
  }
  /** Brings a node to the middle, seen from the same side and distance. */
  private panTo(index: number): void {
    const { position, target } = this.pose();
    const node = new T.Vector3().fromArray(this.positions, index * 3);
    const direction = position.clone().sub(target).normalize();
    this.lookAt(node, direction, position.distanceTo(target));
    this.remember(([i]) => this.panTo(i!), [index]);
  }
  /** Where the camera is or, during an animation, where it is going. */
  private pose() {
    if (this.animates("camera")) return this.goal;
    return { position: this.camera.position, target: this.controls.target };
  }
  private moveCamera(to: T.Vector3, target: T.Vector3): void {
    // Flush any residual damping before starting a controlled transition.
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    this.forget();
    this.goal = { position: to, target };
    const from = this.camera.position.clone();
    const fromTarget = this.controls.target.clone();
    const step = (k: number) => {
      this.camera.position.lerpVectors(from, to, k);
      this.controls.target.lerpVectors(fromTarget, target, k);
    };
    if (this.reduced) {
      step(1);
      this.controls.update();
    } else this.animate("camera", CAMERA_TWEEN_MS, step);
    this.invalidate();
  }
  focusNode(index: number): void {
    if (!this.isVisible(index)) return;
    this.lookAt(new T.Vector3().fromArray(this.positions, index * 3), this.direction(), 65);
    this.remember(([i]) => this.focusNode(i!), [index]);
  }
  resetCamera(): void {
    const front = new T.Vector3(0, 0, 1);
    const { target, distance } = this.fit(this.visibleNodes(), front);
    this.overviewDistance = distance;
    this.controls.maxDistance = distance * 1.65;
    this.controls.minDistance = Math.max(3, distance * 0.025);
    this.lookAt(target, front, distance);
    this.remember(() => this.resetCamera());
  }
  frameNodes(indices: Uint32Array): void {
    const shown = this.visibleNodes(indices);
    if (!shown.length) return;
    const direction = this.direction();
    const { target, distance } = this.fit(shown, direction);
    // In the small part beside a phone's details, fitting them can take more distance than zooming.
    this.controls.maxDistance = Math.max(this.controls.maxDistance, distance);
    this.lookAt(target, direction, distance);
    this.remember((nodes) => this.frameNodes(Uint32Array.from(nodes)), indices);
  }
  /** What to look at, and from how far, so that the nodes fill the uncovered area. */
  private fit(indices: number[], direction: T.Vector3) {
    const orientation = new T.Quaternion().setFromRotationMatrix(
      new T.Matrix4().lookAt(direction, new T.Vector3(), this.camera.up),
    );
    const inverse = orientation.clone().invert();
    const points = indices.map((i) =>
      new T.Vector3().fromArray(this.positions, i * 3).applyQuaternion(inverse),
    );
    const centre = new T.Box3().setFromPoints(points).getCenter(new T.Vector3());
    const { view } = this;
    const halfPixel = Math.tan(T.MathUtils.degToRad(this.camera.fov / 2)) / this.height;
    const perPixel = halfPixel * 0.88;
    // Beside a phone's details the camera looks past the nodes, and near ones shift more than far.
    const [dx, dy] = this.offCentre().map((d) => d * 2 * halfPixel) as [number, number];
    const needed = points.map((p) => {
      const { x, y, z } = p.sub(centre);
      const [across, down] = [Math.abs(x + dx * z), Math.abs(y - dy * z)];
      return z + Math.max(across / view.width, down / view.height) / perPixel;
    });
    return { target: centre.applyQuaternion(orientation), distance: Math.max(12, ...needed) };
  }
  /** Shows `point` in the middle of the uncovered part of the canvas. */
  private lookAt(point: T.Vector3, direction: T.Vector3, wanted: number): void {
    const { camera, height } = this;
    const distance = this.allowed(wanted);
    const perPixel = (2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * distance) / height;
    const [dx, dy] = this.offCentre();
    const turn = new T.Matrix4().lookAt(direction, new T.Vector3(), camera.up);
    const shift = new T.Vector3(-dx, dy, 0).multiplyScalar(perPixel).applyMatrix4(turn);
    this.turnTo(point.clone().add(shift), direction, distance);
  }
  private allowed(distance: number): number {
    return T.MathUtils.clamp(distance, this.controls.minDistance, this.controls.maxDistance);
  }
  private turnTo(target: T.Vector3, direction: T.Vector3, wanted: number): void {
    const distance = this.allowed(wanted);
    this.camera.far = Math.max(10000, distance * 4);
    this.moveCamera(target.clone().addScaledVector(direction, distance), target);
  }
  zoomBy(factor: number): void {
    if (factor === 1) return;
    // From where the camera is going: a second click during the animation adds to the first.
    const { position, target } = this.pose();
    const direction = position.clone().sub(target).normalize();
    this.turnTo(target.clone(), direction, position.distanceTo(target) / factor);
  }

  // ---- Frame --------------------------------------------------------------------------------

  protected resizeCanvas(): void {
    this.renderer.setSize(this.width, this.height, false);
  }
  protected draw(time: number): boolean {
    const moving = this.updateControls(time);
    const { camera, width, height } = this;
    this.aim();
    if (this.stale)
      this.batches.update(
        this.data,
        this.positions,
        this.mask,
        this.selected,
        this.related,
        this.edgeMask,
      );
    this.stats.visibleEdges = this.batches.visibleEdges;
    this.reportZoom(
      this.overviewDistance / camera.position.distanceTo(this.controls.target),
      ZOOM_BANDS,
    );
    this.batches.updateProjection(camera, width, height, this.hovered);
    this.drawNames();
    this.renderer.render(this.world, camera);
    return moving;
  }
  /** Shifts the optical centre into the uncovered area; the orbit target stays the data's centre. */
  private aim(): void {
    const { camera, centre, width, height } = this;
    const [shiftX, shiftY] = [width / 2 - centre[0], height / 2 - centre[1]];
    camera.setViewOffset(width, height, shiftX, shiftY, width, height);
    camera.updateMatrixWorld();
  }
  /**
   * OrbitControls decays its motion per frame, so a slow device would stretch the same tail over
   * seconds: the factor is scaled by elapsed time. It also reports motion down to a microscopic
   * epsilon: anything below about a quarter of a pixel counts as still, so the scene comes to rest.
   */
  private updateControls(time: number): boolean {
    const { camera, controls } = this;
    const elapsed = time - (this.lastFrameTime ?? time - FRAME_60FPS_MS);
    this.lastFrameTime = time;
    const frames = T.MathUtils.clamp(elapsed, 1000 / 240, 250) / FRAME_60FPS_MS;
    controls.dampingFactor = 1 - (1 - DAMPING_AT_60FPS) ** frames;
    const position = camera.position.clone();
    const quaternion = camera.quaternion.clone();
    if (!controls.update()) return false;
    const distance = camera.position.distanceTo(controls.target);
    return (
      camera.position.distanceTo(position) / distance >= 2e-4 ||
      camera.quaternion.angleTo(quaternion) >= 2e-4
    );
  }
  private drawNames(): void {
    const overview = this.level === ZoomLevel.Overview;
    const names = this.placeNames(
      (kind) => (kind === NodeKind.Anchor ? 3 : 4),
      (i, rank) => {
        if (overview && (rank === 4 || (rank === 3 && this.data.nodes.labelDetailOnly?.[i])))
          return null;
        const { x, y, z } = this.onScreen(this.positions, i);
        // A highlighted node behind the camera cannot be named, but still counts as unnamed.
        return { x: Math.abs(z) > 1 ? -Infinity : x, y, gap: LABEL_GAP };
      },
    );
    this.labels.forEach((label, j) => {
      const name = names[j];
      // Runs on every camera frame: write only what changed, so the browser has less to lay out.
      const display = name ? "block" : "none";
      if (label.style.display !== display) label.style.display = display;
      if (!name) {
        delete label.dataset.nodeIndex;
        return;
      }
      const text = this.data.nodes.labels[name.index]!;
      if (label.textContent !== text) label.textContent = text;
      label.dataset.nodeIndex = String(name.index);
      label.style.transform = `translate(${name.x}px,${name.y}px)`;
      const width = `${name.width}px`;
      if (label.style.width !== width) label.style.width = width;
    });
  }

  // ---- Picking and input --------------------------------------------------------------------

  /** The point at `index` in CSS pixels from the host's corner; z outside [-1, 1] is not drawn. */
  private onScreen(points: ArrayLike<number>, index = 0, camera = this.camera) {
    const p = new T.Vector3().fromArray(points, index * 3).project(camera);
    return { x: ((p.x + 1) * this.width) / 2, y: ((1 - p.y) * this.height) / 2, z: p.z };
  }
  projectNode(index: number) {
    this.camera.updateMatrixWorld();
    return this.onScreen(this.positions, index);
  }
  projectEdgeMidpoint(index: number) {
    this.camera.updateMatrixWorld();
    const { source, target, kinds } = this.data.edges;
    const curved = kinds[index] === EdgeKind.Bundle;
    return this.onScreen(edgePoint(this.positions, source[index]!, target[index]!, 0.5, curved));
  }
  private pickNode(x: number, y: number): number | null {
    this.camera.updateMatrixWorld();
    const ray = new T.Raycaster();
    const pointer = new T.Vector2((x / this.width) * 2 - 1, 1 - (y / this.height) * 2);
    ray.setFromCamera(pointer, this.camera);
    for (const { object, instanceId, point } of ray.intersectObjects(this.batches.nodes, false)) {
      const index = (object.userData.indices as number[])[instanceId!]!;
      if (this.isVisible(index) && Math.abs(point.project(this.camera).z) <= 1) return index;
    }
    const points = this.visibleNodes().map((index) => ({
      index,
      ...this.onScreen(this.positions, index),
    }));
    return nearestScreenPoint(x, y, points, NODE_SNAP_PX);
  }
  private pickEdges(x: number, y: number): number[] {
    const transform = new T.Matrix4().multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );
    const p = new T.Vector4();
    const clipPoint = (positions: Float32Array, vertex: number) =>
      p
        .fromArray([...positions.subarray(vertex * 3, vertex * 3 + 3), 1])
        .applyMatrix4(transform)
        .toArray();
    const segments: ProjectedSegment[] = [];
    for (const { segmentIndices, positions } of this.batches.segments)
      segmentIndices.forEach((index, j) => {
        const clipped = clipSegment(clipPoint(positions, j * 2), clipPoint(positions, j * 2 + 1));
        if (!clipped) return;
        const [[ax, ay, az], [bx, by, bz]] = clipped.map(([x, y, z, w]) => [
          ((x / w + 1) * this.width) / 2,
          ((1 - y / w) * this.height) / 2,
          z / w,
        ]) as [[number, number, number], [number, number, number]];
        segments.push({ index, ax, ay, az, bx, by, bz });
      });
    return edgeCandidates(x, y, segments, EDGE_PICK_PX);
  }
  private labelIndex(event: PointerEvent): number | null {
    const { nodeIndex } = (event.target as HTMLElement).dataset;
    return nodeIndex === undefined ? null : Number(nodeIndex);
  }
  private pointerDown = (event: PointerEvent): void => {
    if (this.scheduler.stopped || event.button !== 0) return;
    const { clientX: x, clientY: y, pointerId: id } = event;
    this.down = { x, y, id, moved: 0, label: this.labelIndex(event) };
  };
  private pointerMove = (event: PointerEvent): void => {
    if (this.scheduler.stopped) return;
    if (this.down) {
      const moved = Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y);
      this.down.moved = Math.max(this.down.moved, moved);
      if (moved >= DRAG_PX) this.forget();
      return;
    }
    const { x, y } = this.local(event);
    this.setHover(this.labelIndex(event) ?? this.pickNode(x, y));
  };
  private pointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.down?.id) return;
    this.pointerMove(event);
    const { moved, label } = this.down;
    this.down = null;
    if (moved >= DRAG_PX) return;
    const { x, y } = this.local(event);
    const index = label ?? this.pickNode(x, y);
    if (index !== null) this.emit("nodeClick", { index });
    else this.clickEdges(this.pickEdges(x, y));
  };
}
