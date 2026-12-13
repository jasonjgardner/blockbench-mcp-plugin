#!/usr/bin/env node
/**
 * Find z-fighting in a Blockbench .bbmodel: pairs of rendered faces that lie in the same plane
 * and overlap, so the renderer cannot decide which one is in front.
 *
 * Usage:
 *   node find_coplanar_faces.mjs <model.bbmodel> [--poses] [--epsilon <units>] [--near <units>]
 *        [--min-area <units²>] [--limit 200] [--max-pose-times 100] [--include-hidden]
 *
 * --epsilon         largest plane separation still reported as "coplanar"
 * --near            largest separation reported as "near": not coplanar, but close enough to
 *                   flicker at a distance or after an exporter rounds coordinates
 * --min-area        smallest shared area worth reporting; faces that only share an edge or a
 *                   corner have none
 * --poses           also pose every animation at its keyframe times and report conflicts that
 *                   exist only while animated
 * --limit           maximum element pairs listed; counts and patterns always cover every pair
 * --max-pose-times  most keyframe times posed per clip (evenly thinned beyond that)
 * --include-hidden  also check elements with visibility or export switched off
 *
 * The three tolerances default to the model's size, so a 5-unit prop and a 64-unit machine are
 * judged alike: with s = largest model extent / 32, epsilon = 0.001·s, near = 0.02·s and
 * min-area = 0.01·s². The report lists the values used.
 *
 * What counts as a conflict:
 *   - Two faces of different elements whose planes match and whose outlines overlap, facing
 *     the same way. Faces that meet back to back (a butt joint between two solids) are hidden
 *     inside the joint and are not reported.
 *   - Open surfaces are visible from behind in Blockbench's default double-sided rendering,
 *     so their faces are also reported when they lie back to back on another face: a
 *     zero-thickness cube, a cube with a face switched off, and a mesh that is not closed
 *     (some edge is not shared by exactly two faces). Java block models render front sides
 *     only, so back-to-back pairs are not reported for that format.
 *   - Faces of one mesh that are stacked on each other (doubled faces).
 *   Disabled cube faces (texture null) are not rendered and are ignored. The reported gap is
 *   the smallest separation inside the shared region, so slightly tilted faces that cross are
 *   coplanar where they cross.
 *
 * Transforms follow Blockbench: Euler order ZYX in degrees about each node's origin, the
 * element's own rotation first, then every ancestor group's (the math in the headless
 * server's geometry/math.ts and geometry/bounds.ts). Mesh quads are put in perimeter order
 * like MeshFace.getSortedVertices. Animation sampling follows BoneAnimator.interpolate for
 * step, linear and Catmull-Rom keys; bezier keys are sampled linearly and Molang expressions
 * that are not plain numbers are skipped, both listed under notes. Cube bounds follow
 * adjustFromAndToForInflateAndStretch and the Java `rescale` scaling in cube.js.
 *
 * Prints one JSON report to stdout. Exit code 0 means the check ran, whatever it found;
 * 1 means it could not run.
 */
import fs from "node:fs";

const CUBE_FACES = [
  { name: "east", axis: 0, sign: 1 },
  { name: "west", axis: 0, sign: -1 },
  { name: "up", axis: 1, sign: 1 },
  { name: "down", axis: 1, sign: -1 },
  { name: "south", axis: 2, sign: 1 },
  { name: "north", axis: 2, sign: -1 },
];
const AXES = ["x", "y", "z"];
const VALUE_OPTIONS = ["epsilon", "near", "min-area", "limit", "max-pose-times"];
/** Tolerances for a model whose largest extent is REFERENCE_SIZE units. */
const REFERENCE_SIZE = 32;
const REFERENCE = { epsilon: 0.001, near: 0.02, minArea: 0.01 };
const PARALLEL_COS = Math.cos((0.5 * Math.PI) / 180);
const MAX_SELF_CHECK_FACES = 50000;
/** Formats whose materials render front sides only (Format.render_sides === "front"). */
const SINGLE_SIDED_FORMATS = ["java_block"];
const DEG = Math.PI / 180;
const CHANNEL_DEFAULTS = { rotation: [0, 0, 0], position: [0, 0, 0], scale: [1, 1, 1] };

const args = process.argv.slice(2);
const option = name => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : Number(args[index + 1]);
};
const flag = name => args.includes(`--${name}`);

// ---------------------------------------------------------------------------------------
// Vector and transform math
// ---------------------------------------------------------------------------------------

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(a[0], a[1], a[2]);
const normalize = a => (length(a) === 0 ? [0, 0, 0] : scale(a, 1 / length(a)));
const round = (value, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
/** Rounds to significant digits, so tolerances and areas of small models stay readable. */
const roundSig = (value, digits = 4) => (value === 0 ? 0 : Number(value.toPrecision(digits)));
const roundVec = v => v.map(value => round(value));
const vec3 = (value, fallback = [0, 0, 0]) => (Array.isArray(value) && value.length === 3 ? value.map(Number) : fallback);

const mulMat3 = (a, b) => {
  const at = (row, col) => a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col];
  return [at(0, 0), at(0, 1), at(0, 2), at(1, 0), at(1, 1), at(1, 2), at(2, 0), at(2, 1), at(2, 2)];
};
const mulVec = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

/** Rotation matrix for Blockbench Euler angles in degrees (Rz · Ry · Rx). */
function eulerZYX(degrees) {
  const [x, y, z] = degrees.map(value => value * DEG);
  const rx = [1, 0, 0, 0, Math.cos(x), -Math.sin(x), 0, Math.sin(x), Math.cos(x)];
  const ry = [Math.cos(y), 0, Math.sin(y), 0, 1, 0, -Math.sin(y), 0, Math.cos(y)];
  const rz = [Math.cos(z), -Math.sin(z), 0, Math.sin(z), Math.cos(z), 0, 0, 0, 1];
  return mulMat3(rz, mulMat3(ry, rx));
}

const IDENTITY = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
const apply = (transform, point) => add(mulVec(transform.m, point), transform.t);
/** compose(a, b) applies b first, then a. */
const compose = (a, b) => ({ m: mulMat3(a.m, b.m), t: add(mulVec(a.m, b.t), a.t) });

/** p ↦ pivot + offset + R·S·(p − pivot). */
function aboutPivot(pivot, rotation, offset = [0, 0, 0], factors = [1, 1, 1]) {
  const m = mulMat3(eulerZYX(rotation), [factors[0], 0, 0, 0, factors[1], 0, 0, 0, factors[2]]);
  return { m, t: sub(add(pivot, offset), mulVec(m, pivot)) };
}

/** Smallest box around points. Reduces instead of spreading, so very large meshes cannot overflow the stack. */
const boxOf = points => points.reduce(
  (box, p) => ({
    min: [Math.min(box.min[0], p[0]), Math.min(box.min[1], p[1]), Math.min(box.min[2], p[2])],
    max: [Math.max(box.max[0], p[0]), Math.max(box.max[1], p[1]), Math.max(box.max[2], p[2])],
  }),
  { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
);
const boxesTouch = (a, b, pad) => [0, 1, 2].every(axis => a.min[axis] <= b.max[axis] + pad && b.min[axis] <= a.max[axis] + pad);

// ---------------------------------------------------------------------------------------
// Document index
// ---------------------------------------------------------------------------------------

/**
 * Indexes groups and parents for both layouts: 5.0 keeps group definitions in `groups[]` and
 * `{uuid, children}` references in the outliner; 4.x keeps whole groups inline in the outliner.
 */
function indexModel(doc) {
  const definitions = new Map((Array.isArray(doc.groups) ? doc.groups : []).map(group => [group.uuid, group]));
  const groups = new Map();
  const parents = new Map();
  const visit = (node, parent) => {
    if (typeof node === "string") {
      parents.set(node, parent);
      return;
    }
    if (!node || typeof node !== "object" || typeof node.uuid !== "string" || groups.has(node.uuid)) return;
    const definition = definitions.get(node.uuid) ?? node;
    groups.set(node.uuid, {
      uuid: node.uuid,
      name: definition.name ?? node.uuid,
      origin: vec3(definition.origin),
      rotation: vec3(definition.rotation),
      rendered: definition.export !== false && definition.visibility !== false,
      parent,
    });
    (Array.isArray(node.children) ? node.children : []).forEach(child => visit(child, node.uuid));
  };
  (Array.isArray(doc.outliner) ? doc.outliner : []).forEach(node => visit(node, null));
  return { groups, parents };
}

/** Group UUIDs from an element's parent up to the root. */
function ancestors(index, uuid) {
  const parent = index.parents.get(uuid) ?? null;
  const walk = id => (id === null || !index.groups.has(id) ? [] : [id, ...walk(index.groups.get(id).parent)]);
  return walk(parent);
}

/** World transform of each group for a pose (Map of group UUID → {rotation, position, scale}). */
function groupTransforms(index, pose) {
  const cache = new Map();
  const transformOf = uuid => {
    if (uuid === null || !index.groups.has(uuid)) return IDENTITY;
    if (cache.has(uuid)) return cache.get(uuid);
    const group = index.groups.get(uuid);
    const delta = pose.get(uuid);
    const rotation = delta ? add(group.rotation, delta.rotation) : group.rotation;
    const world = compose(transformOf(group.parent), aboutPivot(group.origin, rotation, delta?.position, delta?.scale));
    cache.set(uuid, world);
    return world;
  };
  return transformOf;
}

const isCube = element => element.type === "cube" || (element.type === undefined && Array.isArray(element.from));
const isMesh = element => element.type === "mesh";

function isRendered(index, element, includeHidden) {
  if (!isCube(element) && !isMesh(element)) return false;
  if (includeHidden) return true;
  const groupsRendered = ancestors(index, element.uuid).every(id => index.groups.get(id).rendered);
  return element.visibility !== false && element.export !== false && groupsRendered;
}

// ---------------------------------------------------------------------------------------
// Faces: prepared once in each element's own frame, then placed in the world per pose
// ---------------------------------------------------------------------------------------

function polygonArea3d(points) {
  const sum = points.reduce((total, p, i) => add(total, cross(p, points[(i + 1) % points.length])), [0, 0, 0]);
  return length(sum) / 2;
}

/**
 * A cube's enabled faces as corner loops in its unrotated frame. Bounds follow
 * adjustFromAndToForInflateAndStretch: inflate and stretch grow the box about its center.
 */
function cubeLocalFaces(cube) {
  const from = vec3(cube.from);
  const to = vec3(cube.to);
  const inflate = Number(cube.inflate ?? 0);
  const stretch = vec3(cube.stretch, [1, 1, 1]);
  const half = [0, 1, 2].map(axis => (to[axis] - from[axis]) / 2);
  const reach = [0, 1, 2].map(axis => Math.abs((half[axis] + inflate) * stretch[axis]));
  const lo = [0, 1, 2].map(axis => from[axis] + half[axis] - reach[axis]);
  const hi = [0, 1, 2].map(axis => from[axis] + half[axis] + reach[axis]);
  // With a face switched off the cube is an open box: the backs of its other faces show through the hole.
  const open = CUBE_FACES.some(({ name }) => cube.faces?.[name]?.texture === null);
  return CUBE_FACES.flatMap(({ name, axis, sign }) => {
    if (cube.faces?.[name]?.texture === null) return [];
    const [u, v] = [0, 1, 2].filter(other => other !== axis);
    const plane = sign > 0 ? hi[axis] : lo[axis];
    const corner = (a, b) => [0, 1, 2].map(other => (other === axis ? plane : other === u ? a : b));
    // Counter-clockwise seen from outside, so the first two edges cross to the outward normal.
    const loop = [corner(lo[u], lo[v]), corner(hi[u], lo[v]), corner(hi[u], hi[v]), corner(lo[u], hi[v])];
    const outward = [0, 1, 2].map(other => (other === axis ? sign : 0));
    const points = dot(cross(sub(loop[1], loop[0]), sub(loop[3], loop[0])), outward) < 0 ? loop.toReversed() : loop;
    return [{ face: name, points, thickness: hi[axis] - lo[axis], open }];
  });
}

/** Port of MeshFace.getSortedVertices: a quad's vertex keys in perimeter order. */
function sortedVertexKeys(keys, lookup) {
  if (keys.length < 4) return keys;
  const acrossLine = (base1, base2, top, check) => {
    const line = sub(base2, base1);
    const t = dot(line, line) === 0 ? 0 : dot(sub(top, base1), line) / dot(line, line);
    const normal = sub(add(base1, scale(line, t)), top);
    return dot(sub(check, base2), normal) > 0;
  };
  const [k0, k1, k2, k3] = keys;
  const [p0, p1, p2, p3] = keys.map(lookup);
  if (acrossLine(p1, p2, p0, p3)) return [k2, k0, k1, k3];
  if (acrossLine(p0, p1, p2, p3)) return [k0, k2, k1, k3];
  return keys;
}

/**
 * A mesh's faces as vertex loops in its unrotated frame. The mesh is closed when every edge,
 * compared by position so unwelded seams still match, belongs to exactly two faces; otherwise
 * all of its faces are `open`, because any of them may be seen from behind.
 */
function meshLocalFaces(mesh) {
  const origin = vec3(mesh.origin);
  const vertices = mesh.vertices ?? {};
  const lookup = key => add(origin, vec3(vertices[key]));
  const faces = Object.entries(mesh.faces ?? {}).filter(([, face]) => face && Array.isArray(face.vertices) && face.vertices.length >= 3);
  const positionKeys = new Map(Object.keys(vertices).map(key => [key, lookup(key).map(value => round(value)).join(",")]));
  const edgeKey = (a, b) => {
    const [p, q] = [positionKeys.get(a), positionKeys.get(b)];
    return p < q ? `${p}|${q}` : `${q}|${p}`;
  };
  const edgesOf = keys => keys.map((vertex, i) => edgeKey(vertex, keys[(i + 1) % keys.length]));
  const sorted = faces
    .map(([key, face]) => ({ key, keys: sortedVertexKeys(face.vertices.filter(vertex => vertices[vertex]), lookup) }))
    .filter(({ keys }) => keys.length >= 3);
  const edgeUse = sorted.flatMap(({ keys }) => edgesOf(keys)).reduce((counts, edge) => counts.set(edge, (counts.get(edge) ?? 0) + 1), new Map());
  const open = [...edgeUse.values()].some(count => count !== 2);
  return sorted.map(({ key, keys }) => ({ face: key, points: keys.map(lookup), thickness: Infinity, open }));
}

/** Every rendered element with its local faces and ancestor chain. */
function prepareElements(doc, index, includeHidden) {
  return (doc.elements ?? [])
    .filter(element => isRendered(index, element, includeHidden))
    .map(element => ({
      element,
      chain: ancestors(index, element.uuid),
      localFaces: isCube(element) ? cubeLocalFaces(element) : meshLocalFaces(element),
    }));
}

/** Cube `rescale` (Java block models): a rotated cube is scaled about its origin, as in cube.js updateTransform. */
function rescaleFactors(element) {
  if (!isCube(element) || element.rescale !== true) return [1, 1, 1];
  const [x, y, z] = vec3(element.rotation).map(angle => {
    const folded = Math.abs(angle) > 45 ? 90 - Math.abs(angle) : Math.abs(angle);
    return 1 / Math.cos(folded * DEG);
  });
  return [y * z, x * z, x * y];
}

/** One prepared element in world space for a pose, or undefined when it has no usable face. */
function placeElement(prepared, transforms) {
  const { element, chain, localFaces } = prepared;
  const own = aboutPivot(vec3(element.origin), vec3(element.rotation), [0, 0, 0], rescaleFactors(element));
  const world = compose(transforms(chain[0] ?? null), own);
  const faces = localFaces.flatMap(local => {
    const points = local.points.map(point => apply(world, point));
    // MeshFace.getNormal: cross product of the first two sorted edges.
    const normal = normalize(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    if (length(normal) === 0) return [];
    return [{ ...local, points, normal, box: boxOf(points), area: polygonArea3d(points) }];
  });
  if (faces.length === 0) return undefined;
  return { element, chain, faces, box: boxOf(faces.flatMap(face => [face.box.min, face.box.max])) };
}

// ---------------------------------------------------------------------------------------
// Face-pair test
// ---------------------------------------------------------------------------------------

/** Orders 2D points counter-clockwise around their centroid (faces are convex). */
function counterClockwise(points) {
  const cx = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  return points.toSorted((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
}

/** Sutherland–Hodgman: clips a polygon by each edge of a convex counter-clockwise polygon. */
function clipPolygon(subject, clip) {
  return clip.reduce((output, start, i) => {
    const end = clip[(i + 1) % clip.length];
    const side = p => (end[0] - start[0]) * (p[1] - start[1]) - (end[1] - start[1]) * (p[0] - start[0]);
    return output.flatMap((current, j) => {
      const previous = output[(j + output.length - 1) % output.length];
      const [a, b] = [side(previous), side(current)];
      const crossing = () => {
        const t = a / (a - b);
        return [previous[0] + (current[0] - previous[0]) * t, previous[1] + (current[1] - previous[1]) * t];
      };
      if (a >= 0 && b >= 0) return [current];
      if (a >= 0) return [crossing()];
      return b >= 0 ? [crossing(), current] : [];
    });
  }, subject);
}

const polygonArea2d = points => Math.abs(points.reduce((sum, p, i) => {
  const q = points[(i + 1) % points.length];
  return sum + p[0] * q[1] - q[0] * p[1];
}, 0)) / 2;

/** The shared region of two faces when they z-fight, or undefined when they do not. */
function faceConflict(a, b, settings, backFacesCount = settings.doubleSided) {
  const facing = dot(a.normal, b.normal);
  const seenFromBehind = face => backFacesCount && (face.open || face.thickness <= settings.epsilon);
  if (Math.abs(facing) < PARALLEL_COS || (facing < 0 && !seenFromBehind(a) && !seenFromBehind(b))) return undefined;
  if (!boxesTouch(a.box, b.box, settings.near)) return undefined;
  const base = a.points[0];
  // Cheap reject: all of b lies on one side of a's plane, beyond the tolerance.
  const offsets = b.points.map(p => dot(a.normal, sub(p, base)));
  if (offsets.every(offset => offset > settings.near) || offsets.every(offset => offset < -settings.near)) return undefined;
  const helper = Math.abs(a.normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(a.normal, helper));
  const v = cross(a.normal, u);
  const flatten = p => [dot(sub(p, base), u), dot(sub(p, base), v)];
  const shared = clipPolygon(counterClockwise(a.points.map(flatten)), counterClockwise(b.points.map(flatten)));
  const area = shared.length < 3 ? 0 : polygonArea2d(shared);
  if (area <= 0 || area < settings.minArea) return undefined;
  const region = shared.map(([x, y]) => add(base, add(scale(u, x), scale(v, y))));
  // The smallest separation inside the shared region, measured from a's plane to b's.
  // Whichever face came first, the answer is the same; faces that cross there have none.
  const separations = region.map(point => dot(b.normal, sub(point, b.points[0])));
  const crosses = separations.some(value => value > 0) && separations.some(value => value < 0);
  const gap = crosses ? 0 : Math.min(...separations.map(Math.abs));
  if (gap > settings.near) return undefined;
  return {
    kind: gap <= settings.epsilon ? "coplanar" : "near",
    facing: facing > 0 ? "same" : "back_to_back",
    gap,
    area,
    aCover: area / a.area,
    bCover: area / b.area,
    region: boxOf(region),
    a,
    b,
  };
}

/** First index at or after `lo` in ascending `values` whose value exceeds `limit`. */
function firstAbove(values, limit, lo, hi = values.length) {
  if (lo >= hi) return lo;
  const mid = (lo + hi) >> 1;
  return values[mid] > limit ? firstAbove(values, limit, lo, mid) : firstAbove(values, limit, mid + 1, hi);
}

/** Candidate pairs of anything with a `box` whose bounds touch, found by sweeping along X. */
function touchingPairs(items, pad) {
  const sorted = items.toSorted((a, b) => a.box.min[0] - b.box.min[0]);
  const starts = sorted.map(item => item.box.min[0]);
  return sorted.flatMap((a, i) =>
    sorted
      .slice(i + 1, firstAbove(starts, a.box.max[0] + pad, i + 1))
      .filter(b => boxesTouch(a.box, b.box, pad))
      .map(b => [a, b]));
}

/** Conflicts between the faces of two elements, sweeping the faces instead of testing all against all. */
function facePairConflicts(a, b, settings) {
  const tagged = [
    ...a.faces.filter(face => boxesTouch(face.box, b.box, settings.near)).map(face => ({ box: face.box, face, first: true })),
    ...b.faces.filter(face => boxesTouch(face.box, a.box, settings.near)).map(face => ({ box: face.box, face, first: false })),
  ];
  return touchingPairs(tagged, settings.near)
    .filter(([x, y]) => x.first !== y.first)
    .flatMap(([x, y]) => (x.first ? faceConflict(x.face, y.face, settings) : faceConflict(y.face, x.face, settings)) ?? []);
}

/** Conflicts between different elements as `{a, b, faces}` records; `wanted` limits which pairs are tested. */
function betweenConflicts(items, settings, wanted = () => true) {
  return touchingPairs(items, settings.near)
    .filter(([a, b]) => wanted(a, b))
    .map(([a, b]) => ({ a, b, faces: facePairConflicts(a, b, settings) }))
    .filter(pair => pair.faces.length > 0);
}

/** Doubled faces inside one mesh: same direction, stacked on each other. */
function selfConflicts(item, settings, notes) {
  if (!isMesh(item.element)) return [];
  if (item.faces.length > MAX_SELF_CHECK_FACES) {
    notes.add(`Mesh "${item.element.name}" has ${item.faces.length} faces; its own doubled faces were not checked (limit ${MAX_SELF_CHECK_FACES}).`);
    return [];
  }
  return touchingPairs(item.faces, settings.near).flatMap(([faceA, faceB]) => faceConflict(faceA, faceB, settings, false) ?? []);
}

/** Every conflict of the rest pose: between elements, and doubled faces inside each mesh. */
function restConflicts(items, settings, notes) {
  const within = items.map(item => ({ a: item, b: item, faces: selfConflicts(item, settings, notes) })).filter(pair => pair.faces.length > 0);
  return [...betweenConflicts(items, settings), ...within];
}

// ---------------------------------------------------------------------------------------
// Animation poses
// ---------------------------------------------------------------------------------------

function numericValue(value, fallback) {
  if (value === undefined || value === "") return fallback;
  if (typeof value === "number") return value;
  const parsed = Number(String(value).trim().replace(/f$/, ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function dataPointVector(point, fallback) {
  const values = ["x", "y", "z"].map((axis, i) => numericValue(point?.[axis], fallback[i]));
  return values.includes(undefined) ? undefined : values;
}

const catmullRom = (p0, p1, p2, p3, t) =>
  0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);

/** One channel's value at `time`, or undefined when a keyframe holds a Molang expression. */
function sampleChannel(keys, channel, time) {
  const fallback = CHANNEL_DEFAULTS[channel];
  const sorted = keys
    .toSorted((a, b) => a.time - b.time)
    .map(key => ({
      time: key.time,
      interpolation: key.interpolation,
      pre: dataPointVector(key.data_points?.[0], fallback),
      post: dataPointVector(key.data_points?.at(-1), fallback),
    }));
  if (sorted.some(key => !key.pre || !key.post)) return undefined;
  const first = sorted[0];
  const last = sorted.at(-1);
  if (!first) return fallback;
  if (time <= first.time) return first.pre;
  const exact = sorted.find(key => Math.abs(key.time - time) < 1e-9);
  if (exact) return exact.pre;
  if (time >= last.time) return last.post;
  const nextIndex = sorted.findIndex(key => key.time > time);
  const before = sorted[nextIndex - 1];
  const after = sorted[nextIndex];
  if (!before || !after) return last.post;
  if (before.interpolation === "step") return before.post;
  const t = (time - before.time) / (after.time - before.time);
  if (before.interpolation !== "catmullrom" && after.interpolation !== "catmullrom") {
    return [0, 1, 2].map(axis => before.post[axis] + (after.pre[axis] - before.post[axis]) * t);
  }
  const p0 = sorted[nextIndex - 2]?.post ?? before.post;
  const p3 = sorted[nextIndex + 1]?.pre ?? after.pre;
  return [0, 1, 2].map(axis => catmullRom(p0[axis], before.post[axis], after.pre[axis], p3[axis], t));
}

const boneAnimators = animation =>
  Object.entries(animation.animators ?? {}).filter(([, animator]) => animator && (animator.type ?? "bone") === "bone" && Array.isArray(animator.keyframes));

function samplePose(animation, time, notes) {
  return new Map(boneAnimators(animation).map(([bone, animator]) => {
    const [rotation, position, factors] = ["rotation", "position", "scale"].map(channel => {
      const keys = animator.keyframes.filter(key => key.channel === channel);
      const label = `${animation.name} / ${animator.name ?? bone} / ${channel}`;
      if (keys.some(key => key.interpolation === "bezier")) notes.add(`Bezier keys sampled linearly: ${label}`);
      const value = sampleChannel(keys, channel, time);
      if (value === undefined) notes.add(`Molang channel skipped (left at rest): ${label}`);
      return value ?? CHANNEL_DEFAULTS[channel];
    });
    return [bone, { rotation, position, scale: factors }];
  }));
}

/**
 * Times a clip holds a pose at: every keyframe time plus both ends, thinned to a cap. Times
 * are kept exact, because a rounded time can fall just before a step keyframe.
 */
function poseTimes(animation, limit, notes) {
  const keyTimes = boneAnimators(animation).flatMap(([, animator]) => animator.keyframes.map(key => Number(key.time)));
  const times = [0, ...keyTimes, Number(animation.length ?? 0)]
    .filter(time => Number.isFinite(time) && time >= 0)
    .toSorted((a, b) => a - b)
    .filter((time, i, all) => i === 0 || time - all[i - 1] > 1e-6);
  if (times.length <= limit) return times;
  notes.add(`Clip "${animation.name}" has ${times.length} keyframe times; ${limit} evenly chosen ones were posed. Raise --max-pose-times to pose them all.`);
  const step = (times.length - 1) / Math.max(1, limit - 1);
  return Array.from({ length: limit }, (_, i) => times[Math.round(i * step)]);
}

/** Identifies a face pair whichever element was listed first. */
function conflictKey(pair, face) {
  const [a, b] = [pair.a.element.uuid, pair.b.element.uuid];
  return a <= b ? `${a}|${b}|${face.a.face}|${face.b.face}` : `${b}|${a}|${face.b.face}|${face.a.face}`;
}

const conflictKeys = pairs => new Set(pairs.flatMap(pair => pair.faces.map(face => conflictKey(pair, face))));

/**
 * Conflicts that appear only in animated poses, merged per element pair and clip.
 *
 * Two elements keep their rest relationship when the same animated bones sit above both, so
 * only pairs with different animated ancestors are tested, and unanimated elements reuse
 * their rest placement.
 */
function poseConflicts(prepared, restItems, index, settings, restKeys, animations, notes) {
  const restByUuid = new Map(restItems.map(item => [item.element.uuid, item]));
  const found = animations.flatMap(animation => {
    const animated = new Set(boneAnimators(animation).map(([bone]) => bone));
    const drivers = new Map(prepared.map(entry => [entry.element.uuid, entry.chain.filter(id => animated.has(id)).join("|")]));
    if (![...drivers.values()].some(driver => driver !== "")) return [];
    const movesApart = (a, b) => drivers.get(a.element.uuid) !== drivers.get(b.element.uuid);
    return poseTimes(animation, settings.maxPoseTimes, notes).flatMap(time => {
      const transforms = groupTransforms(index, samplePose(animation, time, notes));
      const items = prepared.flatMap(entry => (drivers.get(entry.element.uuid) === "" ? restByUuid.get(entry.element.uuid) : placeElement(entry, transforms)) ?? []);
      return betweenConflicts(items, settings, movesApart)
        .map(pair => ({ ...pair, faces: pair.faces.filter(face => !restKeys.has(conflictKey(pair, face))) }))
        .filter(pair => pair.faces.length > 0)
        .map(pair => ({ pair, clip: animation.name, time }));
    });
  });
  const merged = found.reduce((byPair, { pair, clip, time }) => {
    const key = `${[pair.a.element.uuid, pair.b.element.uuid].toSorted().join("|")}|${clip}`;
    const entry = byPair.get(key) ?? { pair, clip, times: [] };
    return byPair.set(key, { ...entry, times: [...entry.times, round(time, 5)] });
  }, new Map());
  return [...merged.values()];
}

// ---------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------

/** "+y @ 12" for an axis-aligned plane, otherwise undefined. */
function axisPlane(face) {
  const axis = face.normal.findIndex(component => Math.abs(component) > 0.9999);
  if (axis === -1) return undefined;
  return `${face.normal[axis] > 0 ? "+" : "-"}${AXES[axis]} @ ${round(face.points[0][axis])}`;
}

function describeElement(index, item) {
  const { element, chain, box } = item;
  const shape = isCube(element)
    ? { from: vec3(element.from), to: vec3(element.to), inflate: Number(element.inflate ?? 0), box_uv: element.box_uv === true }
    : { face_count: item.faces.length };
  const rotated = [vec3(element.rotation), ...chain.map(id => index.groups.get(id).rotation)].some(rotation => rotation.some(angle => angle !== 0));
  return {
    uuid: element.uuid,
    name: element.name,
    type: isCube(element) ? "cube" : "mesh",
    group_path: chain.toReversed().map(id => index.groups.get(id).name).join("/") || "(root)",
    origin: vec3(element.origin),
    rotation: vec3(element.rotation),
    ...shape,
    rotated,
    bounds: { min: roundVec(box.min), max: roundVec(box.max) },
  };
}

function describePair(index, pair) {
  const { a, b, faces } = pair;
  const sameBox = [0, 1, 2].every(axis => Math.abs(a.box.min[axis] - b.box.min[axis]) < 1e-6 && Math.abs(a.box.max[axis] - b.box.max[axis]) < 1e-6);
  return {
    kind: faces.some(face => face.kind === "coplanar") ? "coplanar" : "near",
    duplicate: a !== b && sameBox && isCube(a.element) && isCube(b.element),
    same_element: a === b,
    area: roundSig(faces.reduce((sum, face) => sum + face.area, 0)),
    a: describeElement(index, a),
    b: a === b ? undefined : describeElement(index, b),
    bounds_overlap: a === b ? undefined : Object.fromEntries(AXES.map((name, axis) => [name, round(Math.min(a.box.max[axis], b.box.max[axis]) - Math.max(a.box.min[axis], b.box.min[axis]))])),
    faces: faces
      .toSorted((x, y) => y.area - x.area)
      .map(face => ({
        a_face: face.a.face,
        b_face: face.b.face,
        kind: face.kind,
        facing: face.facing,
        plane: axisPlane(face.a) ?? `normal ${roundVec(face.a.normal).join(", ")}`,
        gap: roundSig(face.gap),
        area: roundSig(face.area),
        a_covered: round(face.aCover, 3),
        b_covered: round(face.bCover, 3),
        region: { min: roundVec(face.region.min), max: roundVec(face.region.max) },
      })),
  };
}

const byKindThenArea = (x, y) => (x.kind === y.kind ? y.area - x.area : x.kind === "coplanar" ? -1 : 1);

/** A name with its numbers blanked, so `rail_-1.79_0.4` and `rail_1.79_2.04` fall in one pattern. */
const nameStem = name => String(name).replace(/[-+]?\d+(\.\d+)?/g, "#");

/** Described pairs grouped into repeated patterns by part-name stems and kind, largest total area first. */
function summarizePatterns(pairs) {
  const groups = pairs.reduce((byPattern, pair) => {
    const parts = [nameStem(pair.a.name), nameStem(pair.b?.name ?? pair.a.name)].toSorted().join(" ~ ");
    const key = `${pair.kind}|${parts}`;
    const entry = byPattern.get(key) ?? { parts, kind: pair.kind, pairs: 0, area: 0, planes: [] };
    return byPattern.set(key, {
      ...entry,
      pairs: entry.pairs + 1,
      area: entry.area + pair.area,
      planes: [...new Set([...entry.planes, ...pair.faces.map(face => face.plane)])],
    });
  }, new Map());
  return [...groups.values()].map(group => ({ ...group, area: roundSig(group.area), planes: group.planes.slice(0, 8) })).toSorted(byKindThenArea);
}

/** Tolerances from the command line, falling back to values scaled to the model's size. */
function resolveSettings(modelSize, format) {
  const unit = modelSize > 0 ? modelSize / REFERENCE_SIZE : 1;
  const epsilon = option("epsilon") ?? REFERENCE.epsilon * unit;
  return {
    epsilon,
    // "near" can never be tighter than "coplanar".
    near: Math.max(option("near") ?? REFERENCE.near * unit, epsilon),
    minArea: option("min-area") ?? REFERENCE.minArea * unit * unit,
    limit: option("limit") ?? 200,
    maxPoseTimes: Math.max(2, option("max-pose-times") ?? 100),
    doubleSided: !SINGLE_SIDED_FORMATS.includes(format),
  };
}

function main() {
  const file = args.find((arg, i) => !arg.startsWith("--") && !VALUE_OPTIONS.some(name => args[i - 1] === `--${name}`));
  const invalid = VALUE_OPTIONS.find(name => option(name) !== undefined && !(option(name) >= 0));
  if (!file || invalid) {
    console.error(invalid ? `--${invalid} needs a number of 0 or more.` : "Usage: node find_coplanar_faces.mjs <model.bbmodel> [--poses] [--epsilon n] [--near n] [--min-area n] [--limit n] [--max-pose-times n] [--include-hidden]");
    return 1;
  }
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  const index = indexModel(doc);
  const notes = new Set();
  const legacy = Number.parseFloat(doc.meta?.format_version ?? "0") < 5;

  const prepared = prepareElements(doc, index, flag("include-hidden"));
  const restTransforms = groupTransforms(index, new Map());
  const items = prepared.flatMap(entry => placeElement(entry, restTransforms) ?? []);
  const modelBox = items.length > 0 ? boxOf(items.flatMap(item => [item.box.min, item.box.max])) : { min: [0, 0, 0], max: [0, 0, 0] };
  const modelSize = Math.max(...sub(modelBox.max, modelBox.min));
  const settings = resolveSettings(modelSize, doc.meta?.model_format);

  const rest = restConflicts(items, settings, notes);
  const pairs = rest.map(pair => describePair(index, pair)).toSorted(byKindThenArea);

  const animations = Array.isArray(doc.animations) ? doc.animations : [];
  const wantsPoses = flag("poses") && animations.length > 0;
  const hasArmature = (doc.elements ?? []).some(element => element?.type === "armature" || element?.type === "armature_bone");
  if (wantsPoses && hasArmature) notes.add("Armature bones are not posed: skinned meshes were checked in the rest pose only.");
  if (wantsPoses && legacy) notes.add("Animated poses were not checked: keyframe signs differ before format 5.0. Convert the file first (bbmodel_convert_legacy, or open and save it in Blockbench 5).");
  const posed = wantsPoses && !legacy
    ? poseConflicts(prepared, items, index, settings, conflictKeys(rest), animations, notes)
      .map(({ pair, clip, times }) => ({ clip, times, ...describePair(index, pair) }))
      .toSorted(byKindThenArea)
    : [];

  const rendered = new Set(items.map(item => item.element.uuid));
  const report = {
    file,
    format: doc.meta?.model_format ?? null,
    format_version: doc.meta?.format_version ?? null,
    model_size: round(modelSize),
    settings: { epsilon: roundSig(settings.epsilon), near: roundSig(settings.near), min_area: roundSig(settings.minArea), back_faces_checked: settings.doubleSided },
    counts: {
      elements_checked: items.length,
      faces_checked: items.reduce((sum, item) => sum + item.faces.length, 0),
      elements_skipped_hidden: (doc.elements ?? []).filter(element => (isCube(element) || isMesh(element)) && !rendered.has(element.uuid)).length,
      coplanar_pairs: pairs.filter(pair => pair.kind === "coplanar").length,
      near_pairs: pairs.filter(pair => pair.kind === "near").length,
      duplicate_pairs: pairs.filter(pair => pair.duplicate).length,
      pose_only_pairs: posed.length,
      poses_checked: wantsPoses && !legacy,
      listed: Math.min(pairs.length, settings.limit),
    },
    patterns: summarizePatterns(pairs),
    conflicts: pairs.slice(0, settings.limit),
    pose_conflicts: posed.slice(0, settings.limit),
    notes: [...notes],
  };
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`find_coplanar_faces: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
