import type { Vec2, Vec3 } from "../../headless/document/schema";
import { aboutPivot, add, apply, compose, IDENTITY, sub, type IAffine } from "../../headless/geometry/math";
import { mergeAgents, parseAgents, UNKNOWN_AGENT } from "../../lib/agent-names";
import { pngSize } from "../../lib/png";

/** Static, flat-shaded geometry in the viewer's 12-float vertex layout. */
export interface ImportedModel {
  agents: string;
  vertices: Float32Array;
  indices: Uint32Array;
  textures: string[];
  cubes: number;
  meshes: number;
}

type Entry = Record<string, unknown>;
type Texture = { kind: number; width: number; height: number };
const zero: Vec3 = [0, 0, 0];
const stride = 12;

function record(value: unknown): Entry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a Blockbench project with valid elements and faces.");
  }
  return value as Entry;
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e6) {
    throw new Error("The model contains invalid coordinates.");
  }
  return value;
}

function vector(value: unknown): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) throw new Error("Invalid 3D point in model.");
  return [number(value[0]), number(value[1]), number(value[2])];
}

// Blockbench 4 stores the group transform inline, 5 references a group by UUID.
function parents(doc: Entry): Map<string, IAffine | null> {
  const result = new Map<string, IAffine | null>();
  const groups = new Map<unknown, Entry>();
  if (Array.isArray(doc.groups)) {
    for (const item of doc.groups) groups.set(record(item).uuid, item);
  }
  function visit(nodes: unknown, parent: IAffine | null, depth: number): void {
    if (depth > 64) throw new Error("The model has too many nested groups.");
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (typeof node === "string") {
        result.set(node, parent);
        continue;
      }
      const ref = record(node);
      const group = groups.get(ref.uuid) ?? ref;
      const transform = parent && group.visibility !== false
        ? compose(parent, aboutPivot(vector(group.origin ?? zero), vector(group.rotation ?? zero)))
        : null;
      visit(ref.children, transform, depth + 1);
    }
  }
  visit(doc.outliner, IDENTITY, 0);
  return result;
}

function textureTable(doc: Entry, images: string[]): Map<unknown, Texture> {
  const table = new Map<unknown, Texture>();
  const resolution = record(doc.resolution ?? {});
  let pixels = 0;
  if (!Array.isArray(doc.textures)) return table;
  for (const [i, item] of doc.textures.entries()) {
    const t = record(item);
    const url = t.source;
    // Never resolve paths or external URLs supplied by a project.
    if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) continue;
    if (images.length >= 32) throw new Error("Use at most 32 embedded PNG textures.");
    const { width, height } = pngSize(Uint8Array.from(atob(url.slice(22, 54)), c => c.charCodeAt(0)));
    pixels += width * height;
    if (!width || !height || width > 4096 || height > 4096 || pixels > 16 * 1024 ** 2) {
      throw new Error("Use smaller PNG textures (4096 pixels per side, 16 megapixels total).");
    }
    const texture = {
      kind: 8 + images.length,
      width: number(t.uv_width ?? resolution.width ?? width),
      height: number(t.uv_height ?? resolution.height ?? height),
    };
    if (texture.width < 1 || texture.height < 1) throw new Error("Invalid texture UV resolution.");
    images.push(url);
    table.set(i, texture);
    table.set(String(i), texture);
    if (typeof t.uuid === "string") table.set(t.uuid, texture);
    if (typeof t.id === "string") table.set("#" + t.id, texture);
  }
  return table;
}

// Bits 0, 1 and 2 pick the high X, Y and Z coordinates. Start at the top
// left of each face and wind counterclockwise when seen from outside.
const corners = {
  south: [6, 4, 5, 7], north: [3, 1, 0, 2], east: [7, 5, 1, 3],
  west: [2, 0, 4, 6], up: [2, 6, 7, 3], down: [4, 0, 1, 5],
};

/** Load a disclosed comparison run in its bind pose, ignoring unsupported node types. */
export function importModel(source: string): ImportedModel {
  if (source.length > 16 * 1024 ** 2) throw new Error("Use a .bbmodel file under 16 MB.");
  let parsed: unknown;
  try { parsed = JSON.parse(source); }
  catch { throw new Error("Choose an uncompressed .bbmodel JSON file."); }
  const doc = record(parsed);
  if (!Array.isArray(doc.elements)) throw new Error("The file is missing Blockbench elements.");
  if (doc.ai_used !== true) {
    throw new Error("This project doesn't declare AI use. Choose a .bbmodel with ai_used set to true.");
  }
  // Treat names from a file like incoming MCP client names, even for published runs.
  const names = typeof doc.ai_agents === "string" ? parseAgents(doc.ai_agents) : [];
  const agents = mergeAgents(undefined, names) || UNKNOWN_AGENT;
  if (doc.elements.length > 8192) throw new Error("Use a project with at most 8,192 elements.");
  const textures: string[] = [];
  const materials = textureTable(doc, textures);
  const transforms = parents(doc);
  const vertices: number[] = [], indices: number[] = [];
  let cubes = 0, meshes = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];

  function polygon(points: Vec3[], uv: Vec2[], texture: Texture | undefined): void {
    if (points.length < 3) return;
    const [x, y, z] = sub(points[1], points[0]), [a, b, c] = sub(points[2], points[0]);
    const nx = y * c - z * b, ny = z * a - x * c, nz = x * b - y * a;
    const length = Math.hypot(nx, ny, nz);
    if (!length) return;
    if (indices.length + (points.length - 2) * 3 > 65536 * 3) throw new Error("Use a model with at most 65,536 triangles.");
    const base = vertices.length / stride;
    points.forEach((point, i) => {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], point[k]);
        hi[k] = Math.max(hi[k], point[k]);
      }
      const [u, v] = uv[i];
      vertices.push(...point, nx / length, ny / length, nz / length, .77, .77, .77,
        texture?.kind ?? 0, texture ? u / texture.width : 0, texture ? v / texture.height : 0);
      if (i >= 2) indices.push(base, base + i - 1, base + i);
    });
  }

  for (const item of doc.elements) {
    const e = record(item);
    const parent = typeof e.uuid === "string" ? transforms.get(e.uuid) : undefined;
    if (parent === null || e.visibility === false || (e.type && e.type !== "cube" && e.type !== "mesh")) continue;
    const origin = vector(e.origin ?? zero);
    const world = compose(parent ?? IDENTITY, aboutPivot(origin, vector(e.rotation ?? zero)));
    const faces = record(e.faces ?? {});
    const start = indices.length;
    if (e.type === "mesh") {
      const points = record(e.vertices);
      for (const value of Object.values(faces)) {
        const face = record(value);
        if (face.texture === null) continue;
        const keys = face.vertices;
        if (!Array.isArray(keys) || keys.length > 256) throw new Error("Invalid mesh face.");
        const map = record(face.uv ?? {});
        const uv: Vec2[] = [];
        const positions = keys.map((key): Vec3 => {
          if (typeof key !== "string" || !Object.hasOwn(points, key)) throw new Error("Missing mesh vertex.");
          const pair = map[key];
          uv.push(Array.isArray(pair) ? [number(pair[0]), number(pair[1])] : [0, 0]);
          return apply(world, add(origin, vector(points[key])));
        });
        polygon(positions, uv, materials.get(face.texture));
      }
      if (indices.length > start) meshes++;
    } else {
      const from = vector(e.from), to = vector(e.to);
      const inflate = number(e.inflate ?? 0);
      const points = Array.from({ length: 8 }, (_, i) => {
        const point = from.map((n, axis) => (i & (1 << axis))
          ? Math.max(n, to[axis]) + inflate : Math.min(n, to[axis]) - inflate);
        return apply(world, point as Vec3);
      });
      for (const [side, order] of Object.entries(corners)) {
        const face = record(faces[side] ?? {});
        if (face.texture === null) continue;
        const texture = materials.get(face.texture);
        const rect = face.uv ?? [0, 0, texture?.width ?? 1, texture?.height ?? 1];
        if (!Array.isArray(rect) || rect.length !== 4) throw new Error("Invalid cube UV rectangle.");
        const [u, v, U, V] = rect.map(number);
        const uv: Vec2[] = [[u, v], [u, V], [U, V], [U, v]];
        const turn = Math.round(number(face.rotation ?? 0) / 90);
        polygon(order.map(i => points[i]), order.map((_, i) => uv[(i + turn) & 3]), texture);
      }
      if (indices.length > start) cubes++;
    }
  }

  const size = Math.max(...hi.map((n, k) => n - lo[k]));
  if (!(size > 0)) throw new Error("No visible cube or mesh faces found.");
  for (let i = 0; i < vertices.length; i += stride) {
    for (let k = 0; k < 3; k++) {
      vertices[i + k] = (vertices[i + k] - (lo[k] + hi[k]) / 2) / size * 10.5 + (k === 2 ? 1 : 0);
    }
  }
  return { agents, vertices: new Float32Array(vertices), indices: new Uint32Array(indices), textures, cubes, meshes };
}
