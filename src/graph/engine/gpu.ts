import * as T from "three";
import { buildBuffers, NODE_COLORS, NODE_RADII } from "./buffers";
import type { InstanceBuffer, SegmentBuffer } from "./buffers";
import type { SceneData } from "./types";

const nodeVertex = `
attribute float nodeAlpha;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  vec3 n = normalize(mat3(modelViewMatrix * instanceMatrix) * normal);
  vec3 color = instanceColor;
  if (nodeAlpha < 0.5) color = mix(color, vec3(dot(color, vec3(0.2126,0.7152,0.0722))), 0.75);
  vColor = color * (0.65 + 0.35 * abs(dot(n, normalize(vec3(0.3,0.6,1.0)))));
  vAlpha = nodeAlpha;
  gl_Position = projectionMatrix * p;
}`;
const nodeFragment = `
varying vec3 vColor; varying float vAlpha;
void main() {
  if(vAlpha <= 0.0) discard;
  gl_FragColor = vec4(vColor, vAlpha);
  #include <colorspace_fragment>
}`;
const edgeVertex = `
attribute vec3 edgeColor; attribute float edgeAlpha; attribute float lineDistance;
varying vec3 vColor; varying float vAlpha; varying float vDistance;
void main() {
  vColor=edgeColor; vAlpha=edgeAlpha; vDistance=lineDistance;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
}`;
const edgeFragment = `
uniform bool dashed; uniform float density;
varying vec3 vColor; varying float vAlpha; varying float vDistance;
void main() {
  if(vAlpha<=0.0 || (dashed && mod(vDistance,5.0)>3.0)) discard;
  gl_FragColor=vec4(vColor,vAlpha > 0.5 ? vAlpha : vAlpha * density);
  #include <colorspace_fragment>
}`;
/** One instanced mesh per node kind and one line batch per edge style (solid, dashed). */
export class GpuBatches {
  /** `userData.indices` holds the node index of each instance. */
  readonly nodes: T.InstancedMesh<T.BufferGeometry, T.ShaderMaterial>[];
  readonly edges: T.LineSegments<T.BufferGeometry, T.ShaderMaterial>[];
  visibleNodes = 0;
  visibleEdges = 0;
  segments: SegmentBuffer[] = [];
  private buffers: InstanceBuffer[] = [];
  private positions: Float32Array = new Float32Array();
  private selected: number | null = null;
  /** Circle around the selected node. */
  private readonly ring = new T.Mesh(
    new T.RingGeometry(1.12, 1.2, 32),
    new T.MeshBasicMaterial({
      color: 0xa6c4dd,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
      depthWrite: false,
    }),
  );
  constructor(
    private scene: T.Scene,
    data: SceneData,
  ) {
    const cube = NODE_RADII[2]! * 1.5;
    const geometries = [
      new T.SphereGeometry(NODE_RADII[0], 10, 7),
      new T.OctahedronGeometry(NODE_RADII[1]),
      new T.BoxGeometry(cube, cube, cube),
      new T.TetrahedronGeometry(NODE_RADII[3]),
      new T.TorusGeometry(1.9, 0.35, 4, 12),
    ];
    this.nodes = geometries.map((geometry, kind) => {
      const count = data.nodes.kinds.filter((k) => k === kind).length;
      const alpha = new T.InstancedBufferAttribute(new Float32Array(count), 1);
      geometry.setAttribute("nodeAlpha", alpha);
      const material = new T.ShaderMaterial({
        vertexShader: nodeVertex,
        fragmentShader: nodeFragment,
        transparent: true,
      });
      const mesh = new T.InstancedMesh(geometry, material, count);
      // No per-instance sorting; opaque active nodes write depth, edges do not.
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      mesh.visible = count > 0;
      return mesh;
    });
    this.edges = [false, true].map((dashed) => {
      const material = new T.ShaderMaterial({
        vertexShader: edgeVertex,
        fragmentShader: edgeFragment,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        uniforms: { dashed: { value: dashed }, density: { value: 1 } },
      });
      const line = new T.LineSegments(new T.BufferGeometry(), material);
      line.frustumCulled = false;
      return line;
    });
    this.ring.renderOrder = 2;
    scene.add(this.ring, ...this.nodes, ...this.edges);
  }
  /** After a change of data, masks, selection or positions; `updateProjection` must follow. */
  update(
    data: SceneData,
    positions: Float32Array,
    mask: Uint8Array | null,
    selected: number | null,
    related: ReadonlySet<number>,
    edgeMask: Uint8Array | null = null,
  ): void {
    const b = buildBuffers(data, mask, selected, related, positions, edgeMask);
    this.buffers = b.nodes;
    this.segments = b.edges;
    this.positions = positions;
    this.selected = selected;
    this.visibleNodes = b.visibleNodes;
    this.visibleEdges = b.visibleEdges;
    const color = new T.Color();
    b.nodes.forEach(({ indices, alpha }, kind) => {
      const mesh = this.nodes[kind]!;
      mesh.userData.indices = indices;
      indices.forEach((index, j) =>
        mesh.setColorAt(j, color.set(index === selected ? 0xc5dcec : NODE_COLORS[kind]!)),
      );
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      const attribute = mesh.geometry.getAttribute("nodeAlpha");
      attribute.array.set(alpha);
      attribute.needsUpdate = true;
    });
    b.edges.forEach((buffer, s) => {
      const line = this.edges[s]!;
      // Geometry replacement happens on data/style changes, never on camera-only frames.
      line.geometry.dispose();
      line.geometry = new T.BufferGeometry()
        .setAttribute("position", new T.BufferAttribute(buffer.positions, 3))
        .setAttribute("edgeColor", new T.BufferAttribute(buffer.colors, 3))
        .setAttribute("edgeAlpha", new T.BufferAttribute(buffer.alpha, 1))
        .setAttribute("lineDistance", new T.BufferAttribute(buffer.distance, 1));
      line.visible = buffer.indices.length > 0;
    });
  }
  /**
   * Sizes the nodes for the camera, so that distant ones stay visible, and thins the lines out when
   * they share little space. Leaves the edge geometry untouched. CPU scales also keep raycasts accurate.
   */
  updateProjection(
    camera: T.PerspectiveCamera,
    width: number,
    height: number,
    hovered: number | null = null,
  ): void {
    const matrix = new T.Matrix4();
    const place = (mesh: T.InstancedMesh, instance: number, point: T.Vector3, size: number) =>
      mesh.setMatrixAt(instance, matrix.makeScale(size, size, size).setPosition(point));
    const point = new T.Vector3();
    const projected = new T.Vector3();
    const flat = new T.Vector2();
    /** World size of a screen pixel at depth 1. */
    const unit = (2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2))) / height;
    // The part of the screen the visible nodes take up, in clip space (-1 to 1).
    const footprint = new T.Box2(new T.Vector2(1, 1), new T.Vector2(-1, -1));
    let largestRadiusPx = 0;
    let chosen: { kind: number; instance: number; depth: number; size: number } | null = null;
    for (const [kind, { indices, scale }] of this.buffers.entries()) {
      const mesh = this.nodes[kind]!;
      const radius = NODE_RADII[kind]!;
      const [minimumPx, absoluteMinimumPx] = kind === 0 ? [2.3, 1.5] : [3.5, 2.3];
      for (const [instance, index] of indices.entries()) {
        point.fromArray(this.positions, index * 3);
        const z = projected.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
        const depth = Math.max(0, -z);
        const pixel = (depth * unit) / radius;
        const emphasis = scale[instance]! * (index === hovered ? 1.15 : 1);
        const size =
          emphasis &&
          Math.max(absoluteMinimumPx * pixel, Math.max(1, minimumPx * pixel) * emphasis);
        place(mesh, instance, point, size);
        if (!size) continue;
        if (index === this.selected) chosen = { kind, instance, depth, size };
        if (z >= 0) continue;
        const { x, y, z: ndcZ } = projected.copy(point).project(camera);
        footprint.expandByPoint(flat.set(x, y));
        const onScreen = Math.max(Math.abs(x), Math.abs(y), Math.abs(ndcZ)) <= 1;
        if (onScreen && index !== this.selected)
          largestRadiusPx = Math.max(largestRadiusPx, size / pixel);
      }
      mesh.instanceMatrix.needsUpdate = true;
      // Three caches these bounds for raycasting.
      mesh.boundingSphere = null;
      mesh.boundingBox = null;
    }
    this.ring.visible = chosen !== null;
    if (chosen) {
      // Prominence and kind must never make a neighbour visually outrank the selection.
      const { kind, instance, depth, size: ownSize } = chosen;
      const radius = NODE_RADII[kind]!;
      const size = Math.max(ownSize, (largestRadiusPx * 1.15 * depth * unit) / radius);
      this.ring.position.fromArray(this.positions, this.selected! * 3);
      this.ring.quaternion.copy(camera.quaternion);
      this.ring.scale.setScalar(size * radius);
      place(this.nodes[kind]!, instance, this.ring.position, size);
    }
    const span = footprint.max.sub(footprint.min);
    const area = (Math.min(2, span.x) * Math.min(2, span.y) * width * height) / 4;
    // Same edge count in a smaller projected footprint (or a smaller canvas) needs less ink.
    const density = Math.min(1, Math.sqrt(Math.max(1, area) / 600000));
    for (const edge of this.edges) edge.material.uniforms.density!.value = density;
  }
  dispose(): void {
    for (const object of [this.ring, ...this.nodes, ...this.edges]) {
      this.scene.remove(object);
      object.geometry.dispose();
      object.material.dispose();
      if (object instanceof T.InstancedMesh) object.dispose();
    }
  }
}
