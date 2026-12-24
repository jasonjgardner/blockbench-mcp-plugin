#!/usr/bin/env node
/**
 * Bake ambient occlusion into a Blockbench texture. White = open, black = enclosed.
 * Keep surface_detail.mjs in this directory and install pngjs alongside the scripts.
 */
import { readFileSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import {
  EPSILON, applyLevels, blend, clamp, fail, guardOutputs, islandBlur, islandMask, islandTap,
  loadGray, loadImage, parseColour, parseFloats, parseOptions, randomSource, round, saveGray, saveImage,
} from "./surface_detail.mjs";

const usage = `node ambient_occlusion.mjs height --height h.png --out tex_ao.png
  [--albedo a.png --alpha-threshold 8 --depth 4 --radius 8 --directions 8 --wrap --strength 1 --levels 0,1,1]
node ambient_occlusion.mjs bake model.bbmodel --out model_ao.png
  [--texture NAME --size WxH --step 0 --rays 48 --distance 0 --falloff 1 --strength 1 --ground]
  [--exclude NAME ... --blur 1 --padding 4 --seed 0]
node ambient_occlusion.mjs apply --ao model_ao.png [--ao tex_ao.png ...] [--out DIR --name NAME]
  [--albedo a.png --alpha-threshold 8 --albedo-strength 0 --tint "#000000" --floor 0 --mask-gain 2]
  [--mer m.png --roughness-amount 0 --orm] [--normal n.png --height h.png]`;

function stats(field, mask) {
  let count = 0, sum = 0, min = 1, shaded = 0;
  for (let i = 0; i < field.length; i++) {
    if (!mask[i]) continue;
    count++;
    sum += field[i];
    min = Math.min(min, field[i]);
    if (field[i] < 0.9) shaded++;
  }
  return { count, aoMean: count ? round(sum / count) : 1, aoMin: round(min), occludedPct: count ? round(shaded / count) : 0 };
}

/** Bilinear interpolation at pixel centres. Widen the triangle filter when reducing. */
function resize({ data, width, height }, targetWidth, targetHeight) {
  if (width === targetWidth && height === targetHeight) return data;
  function weights(source, target) {
    const ratio = source / target, scale = Math.max(1, ratio);
    return Array.from({ length: target }, (_, i) => {
      const centre = (i + 0.5) * ratio - 0.5;
      const taps = [];
      let total = 0;
      for (let j = Math.max(0, Math.ceil(centre - scale)); j <= Math.min(source - 1, centre + scale); j++) {
        const weight = scale - Math.abs(j - centre);
        total += weight;
        taps.push({ j, weight });
      }
      for (const tap of taps) tap.weight /= total;
      return taps;
    });
  }
  const xs = weights(width, targetWidth), ys = weights(height, targetHeight);
  const rows = new Float64Array(targetWidth * height), out = new Float64Array(targetWidth * targetHeight);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < targetWidth; x++) {
      for (const { j, weight } of xs[x]) rows[y * targetWidth + x] += data[y * width + j] * weight;
    }
  }
  for (let y = 0; y < targetHeight; y++) {
    for (const { j, weight } of ys[y]) {
      for (let x = 0; x < targetWidth; x++) out[y * targetWidth + x] += rows[j * targetWidth + x] * weight;
    }
  }
  return out;
}

// Height map AO. For each direction use the maximum slope to estimate the
// blocked share of a cosine-weighted sky (the squared sine of the horizon angle).
function heightAO(args) {
  const { radius, directions, depth, strength, wrap, out } = args;
  if (radius < 1 || directions < 1) fail("--radius and --directions must be at least 1");
  guardOutputs([out], [args.height, args.albedo]);
  const { width, height, data } = loadGray(args.height);
  const island = islandMask(width, height, args.albedo && loadImage(args.albedo), args.alphaThreshold);
  const [black, white, gamma] = parseFloats(args.levels, 3, "--levels");
  const lines = Array.from({ length: directions }, (_, d) => {
    const angle = 2 * Math.PI * d / directions, samples = [];
    for (let step = 1; step <= radius; step++) {
      const dx = Math.round(Math.cos(angle) * step), dy = Math.round(Math.sin(angle) * step);
      const last = samples.at(-1);
      if (dx !== last?.dx || dy !== last?.dy) samples.push({ dx, dy, factor: depth / Math.hypot(dx, dy) });
    }
    return samples;
  });
  const ao = new Float64Array(data.length).fill(1);
  for (let i = 0; i < data.length; i++) {
    if (!island[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    let blocked = 0;
    for (const line of lines) {
      let horizon = 0;
      for (const { dx, dy, factor } of line) {
        const sample = islandTap(data, island, width, height, x, y, dx, dy, wrap);
        horizon = Math.max(horizon, (sample - data[i]) * factor);
      }
      blocked += horizon ** 2 / (1 + horizon ** 2);
    }
    ao[i] = applyLevels(clamp(1 - blocked * strength / directions), black, white, gamma);
  }
  const { aoMean, aoMin, occludedPct } = stats(ao, island);
  return {
    command: "height", out: saveGray(out, { width, height, data: ao }), size: [width, height],
    radius, depth, aoMean, aoMin, occludedPct,
  };
}

// World transforms. Rotations are row-major matrices applied to column vectors.
const ZERO = [0, 0, 0];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const rotate = (matrix, p) => [dot(matrix[0], p), dot(matrix[1], p), dot(matrix[2], p)];
const transpose = matrix => matrix.map((_, i) => matrix.map(row => row[i]));
const transform = ({ matrix, translation }, p) => add(rotate(matrix, p), translation);

function compose(parent, { origin = ZERO, rotation = ZERO }) {
  // Rz * Ry * Rx around the node's pivot.
  const angles = rotation.map(degree => degree * Math.PI / 180);
  const [cx, cy, cz] = angles.map(Math.cos), [sx, sy, sz] = angles.map(Math.sin);
  const local = [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
  const columns = transpose(local);
  const matrix = parent.matrix.map(row => rotate(columns, row));
  return { matrix, translation: sub(transform(parent, origin), rotate(matrix, origin)) };
}

/** Handle groups[] from 5.0, inline 4.x groups and elements omitted from the outliner. */
function elementTransforms(doc) {
  const identity = { matrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: ZERO };
  const groups = new Map(doc.groups?.map(group => [group.uuid, group]));
  const parents = new Map();
  function walk(nodes, parent) {
    for (const node of nodes) {
      if (typeof node === "string") parents.set(node, parent);
      else {
        const group = { ...node, ...groups.get(node.uuid) };
        walk(node.children ?? [], parent && group.visibility !== false ? compose(parent, group) : null);
      }
    }
  }
  walk(doc.outliner ?? [], identity);
  return element => {
    const parent = parents.has(element.uuid) ? parents.get(element.uuid) : identity;
    return parent && compose(parent, element);
  };
}

// Top left, top right, bottom left, bottom right in BoxGeometry UV order.
// Bits 0, 1 and 2 select the 'to' corner on x, y, z respectively.
const cubeFaces = {
  east:  { corners: [7, 3, 5, 1], axis: 0, sign: 1 },
  west:  { corners: [2, 6, 0, 4], axis: 0, sign: -1 },
  up:    { corners: [2, 3, 6, 7], axis: 1, sign: 1 },
  down:  { corners: [4, 5, 0, 1], axis: 1, sign: -1 },
  south: { corners: [6, 7, 4, 5], axis: 2, sign: 1 },
  north: { corners: [3, 2, 1, 0], axis: 2, sign: -1 },
};

function addCube(scene, cube, world, receives, mapUV) {
  const centre = scale(add(cube.from, cube.to), 0.5);
  const half = sub(cube.to, cube.from).map((d, i) => (d / 2 + (cube.inflate ?? 0)) * (cube.stretch?.[i] ?? 1));
  const points = Array.from({ length: 8 }, (_, bits) =>
    transform(world, centre.map((c, i) => c + (bits & (1 << i) ? half[i] : -half[i]))));
  const inverse = transpose(world.matrix);
  scene.boxes.push({
    inverse, centre: transform(world, centre), half: half.map(Math.abs), ...bounds(points),
  });

  for (const [name, { corners, axis, sign }] of Object.entries(cubeFaces)) {
    const face = cube.faces?.[name];
    if (!face?.uv || !receives(face)) continue;
    const [u1, v1, u2, v2] = face.uv;
    let uv = [[u1, v1], [u2, v1], [u1, v2], [u2, v2]].map(mapUV);
    const turns = ((Math.floor((face.rotation ?? 0) / 90) % 4) + 4) % 4;
    for (let n = 0; n < turns; n++) uv = [uv[2], uv[0], uv[3], uv[1]];
    // Negative stretch or reversed from/to flips the face and the normal.
    const normal = scale(inverse[axis], half[axis] < 0 ? -sign : sign);
    for (const pick of [[0, 1, 2], [1, 3, 2]]) {
      scene.receivers.push({ points: pick.map(i => points[corners[i]]), normal, uv: pick.map(i => uv[i]) });
    }
  }
}

/** Perimeter order from Blockbench MeshFace.getSortedVertices. */
function sortedQuad([a, b, c, d], vertices) {
  function otherSide(base1, base2, top, check) {
    const line = sub(base2, base1);
    const closest = add(base1, scale(line, dot(sub(top, base1), line) / Math.max(dot(line, line), EPSILON)));
    return dot(sub(closest, top), sub(check, base2)) > 0;
  }
  if (otherSide(vertices[b], vertices[c], vertices[a], vertices[d])) return [c, a, b, d];
  if (otherSide(vertices[a], vertices[b], vertices[c], vertices[d])) return [a, c, b, d];
  return [a, b, c, d];
}

function addMesh(scene, mesh, world, receives, mapUV) {
  const local = mesh.vertices ?? {};
  const worldPoints = new Map(Object.entries(local).map(([key, point]) => [key, transform(world, add(mesh.origin ?? ZERO, point))]));
  for (const face of Object.values(mesh.faces ?? {})) {
    let keys = (face.vertices ?? []).filter(key => worldPoints.has(key));
    if (keys.length !== 3 && keys.length !== 4) continue;
    if (keys.length === 4) keys = sortedQuad(keys, local);
    const points = keys.map(key => worldPoints.get(key));
    const n = cross(sub(points[1], points[0]), sub(points[2], points[0]));
    const length = Math.hypot(...n);
    if (length < EPSILON) continue;
    const normal = scale(n, 1 / length);
    const mapped = receives(face) && keys.every(key => face.uv?.[key]);
    for (let i = 1; i + 1 < keys.length; i++) {
      const triangle = [points[0], points[i], points[i + 1]];
      scene.triangles.push(triangle);
      if (mapped) scene.receivers.push({ points: triangle, normal, uv: [0, i, i + 1].map(j => mapUV(face.uv[keys[j]])) });
    }
  }
}

function bounds(points) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let i = 0; i < 3; i++) {
      low[i] = Math.min(low[i], point[i]);
      high[i] = Math.max(high[i], point[i]);
    }
  }
  return { low, high };
}

function matches(ref, index, texture) {
  return ref != null && (ref === index || ref === String(index) || ref === texture.uuid);
}

function pickTexture(doc, wanted) {
  const textures = doc.textures;
  if (!textures?.length) fail("the model has no textures; assign one before baking");
  if (wanted != null) {
    const index = textures.findIndex((tex, i) => wanted === tex.name || matches(wanted, i, tex));
    if (index === -1) fail(`no texture named "${wanted}"; available: ${textures.map(t => t.name ?? "?").join(", ")}`);
    return index;
  }
  const counts = new Array(textures.length).fill(0);
  for (const element of doc.elements ?? []) {
    for (const face of Object.values(element.faces ?? {})) {
      const index = textures.findIndex((tex, i) => matches(face?.texture, i, tex));
      if (index >= 0) counts[index]++;
    }
  }
  return counts.indexOf(Math.max(...counts));
}

function modelGeometry(doc, index, uScale, vScale, excluded) {
  const scene = { boxes: [], triangles: [], receivers: [] };
  const worldOf = elementTransforms(doc);
  const receives = face => matches(face.texture, index, doc.textures[index]);
  const mapUV = ([u, v]) => [u * uScale, v * vScale];
  for (const element of doc.elements ?? []) {
    if (element.visibility === false || excluded.includes(element.name)) continue;
    const world = worldOf(element);
    if (!world) continue;
    if ((element.type ?? "cube") === "cube") addCube(scene, element, world, receives, mapUV);
    if (element.type === "mesh") addMesh(scene, element, world, receives, mapUV);
  }
  if (!scene.receivers.length) fail(`no visible face uses texture "${doc.textures[index].name}"`);
  return scene;
}

/** Project a texel centre onto the nearest edge when it lies outside a UV triangle. */
function nearestEdge(uv, x, y) {
  let best = Infinity, point;
  for (let i = 0; i < 3; i++) {
    const [u, v] = uv[i], next = uv[(i + 1) % 3];
    const dx = next[0] - u, dy = next[1] - v;
    const t = clamp(((x - u) * dx + (y - v) * dy) / Math.max(dx * dx + dy * dy, EPSILON));
    const sx = u + t * dx, sy = v + t * dy;
    const distance = (x - sx) ** 2 + (y - sy) ** 2;
    if (distance < best) {
      best = distance;
      point = [sx, sy];
    }
  }
  return point;
}

/** Conservative rasterization keeps slivers narrower than a texel. Closest sample wins. */
function rasterize(receivers, width, height) {
  const position = new Float64Array(width * height * 3);
  const owner = new Int32Array(width * height).fill(-1);
  const best = new Float64Array(width * height).fill(Infinity);
  for (const [index, { uv, points }] of receivers.entries()) {
    const [[u, v], [u1, v1], [u2, v2]] = uv;
    const ax = u1 - u, ay = v1 - v, bx = u2 - u, by = v2 - v;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < EPSILON) continue;
    const x0 = Math.max(0, Math.floor(Math.min(u, u1, u2))), x1 = Math.min(width, Math.ceil(Math.max(u, u1, u2)));
    const y0 = Math.max(0, Math.floor(Math.min(v, v1, v2))), y1 = Math.min(height, Math.ceil(Math.max(v, v1, v2)));
    for (let row = y0; row < y1; row++) {
      for (let col = x0; col < x1; col++) {
        const i = row * width + col;
        if (best[i] === 0) continue;
        const x = col + 0.5, y = row + 0.5;
        let a = ((x - u) * by - (y - v) * bx) / det, b = ((y - v) * ax - (x - u) * ay) / det;
        let miss = 0;
        if (a < 0 || b < 0 || a + b > 1) {
          const [sx, sy] = nearestEdge(uv, x, y);
          if (Math.max(Math.abs(x - sx), Math.abs(y - sy)) > 0.5 + EPSILON) continue;
          miss = (x - sx) ** 2 + (y - sy) ** 2;
          if (miss >= best[i]) continue;
          a = clamp(((sx - u) * by - (sy - v) * bx) / det);
          b = clamp(((sy - v) * ax - (sx - u) * ay) / det);
        }
        best[i] = miss;
        owner[i] = index;
        for (let k = 0; k < 3; k++) {
          position[3 * i + k] = clamp(1 - a - b) * points[0][k] + a * points[1][k] + b * points[2][k];
        }
      }
    }
  }
  return { position, owner };
}

/** Plane equation and barycentric vectors reused by every ray. */
function triangleOccluder(points) {
  const [p, b, c] = points, ab = sub(b, p), ac = sub(c, p);
  const n = cross(ab, ac), len2 = dot(n, n);
  if (len2 <= EPSILON ** 2) return null;
  const u = scale(cross(ac, n), 1 / len2), v = scale(cross(n, ab), 1 / len2);
  return { ...bounds(points), p, n, u, v };
}

// Skip occluders outside the ray length or behind the tangent plane.
function withinReach({ low, high }, origin, normal, distance) {
  let farthest = 0;
  for (let i = 0; i < 3; i++) {
    if (low[i] > origin[i] + distance || high[i] < origin[i] - distance) return false;
    farthest += normal[i] * ((normal[i] < 0 ? low[i] : high[i]) - origin[i]);
  }
  return farthest > 0;
}

function hitBox({ inverse, half, local }, direction, nearest) {
  // Slab intersection in the cube's local frame.
  let enter = 0, leave = nearest;
  for (let i = 0; i < 3; i++) {
    const d = dot(inverse[i], direction);
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(local[i]) > half[i]) return nearest;
      continue;
    }
    const a = (-half[i] - local[i]) / d, b = (half[i] - local[i]) / d;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
    if (leave < enter) return nearest;
  }
  return enter;
}

function hitTriangle({ n, u, v, plane, u0, v0 }, direction, nearest) {
  const denom = dot(n, direction);
  if (Math.abs(denom) <= 1e-12) return nearest;
  const t = plane / denom;
  if (t <= 1e-7 || t >= nearest) return nearest;
  const a = u0 + t * dot(direction, u), b = v0 + t * dot(direction, v);
  return a >= -EPSILON && b >= -EPSILON && a + b <= 1 + EPSILON ? t : nearest;
}

/** Cosine-weighted hemisphere on a golden spiral, spun about each texel's normal. */
function trace({ position, owner }, scene, args, distance, bias) {
  const { rays, falloff } = args;
  const random = randomSource(args.seed);
  const samples = Array.from({ length: rays }, (_, i) => {
    const radius = Math.sqrt((i + 0.5) / rays), angle = 2 * Math.PI * ((i * 0.6180339887498949) % 1);
    return [radius * Math.cos(angle), radius * Math.sin(angle), Math.sqrt(1 - radius * radius)];
  });
  const triangles = scene.triangles.map(triangleOccluder).filter(Boolean);
  const ao = new Float64Array(owner.length).fill(1);
  const boxes = [], faces = [];
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] < 0) continue;
    const { normal } = scene.receivers[owner[i]];
    const origin = add(position.subarray(3 * i, 3 * i + 3), scale(normal, bias));
    const spin = 2 * Math.PI * random();
    // Cache origin-dependent terms once per texel, outside the per-ray loop.
    boxes.length = faces.length = 0;
    for (const box of scene.boxes) {
      if (!withinReach(box, origin, normal, distance)) continue;
      const local = rotate(box.inverse, sub(origin, box.centre));
      if (local.every((v, k) => Math.abs(v) <= box.half[k])) {
        ao[i] = 0;
        break;
      }
      boxes.push({ inverse: box.inverse, half: box.half, local });
    }
    if (ao[i] === 0) continue;
    for (const face of triangles) {
      if (!withinReach(face, origin, normal, distance)) continue;
      const { p, n, u, v } = face, delta = sub(origin, p);
      faces.push({ n, u, v, plane: -dot(delta, n), u0: dot(delta, u), v0: dot(delta, v) });
    }
    if (!boxes.length && !faces.length) continue;
    const tangent = cross(Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], normal);
    const t = scale(tangent, 1 / Math.hypot(...tangent)), b = cross(normal, t);
    const xAxis = add(scale(t, Math.cos(spin)), scale(b, Math.sin(spin)));
    const yAxis = cross(normal, xAxis);
    let blocked = 0;
    const direction = [0, 0, 0];
    for (const [x, y, z] of samples) {
      for (let k = 0; k < 3; k++) direction[k] = x * xAxis[k] + y * yAxis[k] + z * normal[k];
      let nearest = distance;
      for (const box of boxes) nearest = hitBox(box, direction, nearest);
      for (const face of faces) nearest = hitTriangle(face, direction, nearest);
      if (nearest < distance) blocked += (1 - nearest / distance) ** falloff;
    }
    ao[i] = 1 - blocked / rays;
  }
  return ao;
}

/** Grow UV padding one ring per pass. The source mask stays fixed within each ring. */
function dilate(field, valid, width, height, iterations) {
  const result = field.slice();
  for (let pass = 0; pass < iterations; pass++) {
    const next = valid.slice();
    let grew = false;
    for (let i = 0; i < field.length; i++) {
      if (valid[i]) continue;
      const x = i % width, y = Math.floor(i / width);
      let total = 0, count = 0;
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
          const j = row * width + col;
          if (valid[j]) {
            count++;
            total += result[j];
          }
        }
      }
      if (count) {
        result[i] = total / count;
        next[i] = 1;
        grew = true;
      }
    }
    if (!grew) break;
    valid = next;
  }
  return result;
}

function bake(args, model) {
  const started = performance.now();
  if (args.rays < 1 || args.step < 0 || args.padding < 0) fail("--rays must be at least 1; --step and --padding cannot be negative");
  guardOutputs([args.out], [model]);
  const doc = JSON.parse(readFileSync(model, "utf8"));
  const index = pickTexture(doc, args.texture), texture = doc.textures[index];
  const perTexture = ["free", "image", "optifine_entity", "optifine_part"].includes(doc.meta?.model_format);
  const uvWidth = (perTexture && texture.uv_width) || doc.resolution?.width || texture.width || 16;
  const uvHeight = (perTexture && texture.uv_height) || doc.resolution?.height || texture.height || 16;
  const frames = texture.width && texture.height ? Math.max(1, Math.ceil(uvWidth * texture.height / (uvHeight * texture.width) - 0.05)) : 1;
  let width = texture.width || doc.resolution?.width || 16;
  let height = Math.floor((texture.height || doc.resolution?.height || 16) / frames);
  if (args.size) {
    if (!/^\d+x\d+$/i.test(args.size)) fail("--size expects WxH");
    [width, height] = args.size.toLowerCase().split("x").map(Number);
  }
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) fail("--size expects positive WxH");
  const step = args.step || Math.max(1, Math.ceil(Math.max(width, height) / 512));
  const w = Math.max(1, Math.floor(width / step)), h = Math.max(1, Math.floor(height / step));
  const scene = modelGeometry(doc, index, w / uvWidth, h / uvHeight, args.exclude);
  const { low, high } = bounds([...scene.boxes.flatMap(b => [b.low, b.high]), ...scene.triangles.flat()]);
  const diagonal = Math.hypot(...sub(high, low)), distance = args.distance || diagonal / 4;
  const meshTriangles = scene.triangles.length;
  if (args.ground) {
    const x0 = low[0] - distance, x1 = high[0] + distance, y = low[1], z0 = low[2] - distance, z1 = high[2] + distance;
    const a = [x0, y, z0], b = [x1, y, z0], c = [x0, y, z1], d = [x1, y, z1];
    scene.triangles.push([a, c, b], [b, c, d]);
  }
  const grid = rasterize(scene.receivers, w, h);
  const covered = Uint8Array.from(grid.owner, id => id >= 0);
  const raw = trace(grid, scene, args, distance, diagonal * 1e-4);
  // Never blur buried (fully blocked) samples into their visible neighbours.
  const seen = covered.map((value, i) => value && raw[i] > 1e-6);
  const ao = islandBlur(raw, seen, w, h, args.blur, false);
  for (let i = 0; i < ao.length; i++) {
    if (covered[i]) ao[i] = seen[i] ? clamp(1 - (1 - ao[i]) * args.strength) : 0;
  }
  const padded = dilate(ao, covered, w, h, Math.ceil(args.padding / step) + 1);
  const data = resize({ width: w, height: h, data: padded }, width, height);
  const { count: bakedTexels, aoMean } = stats(ao, covered), visible = stats(ao, seen);
  return {
    command: "bake", out: saveGray(args.out, { width, height, data }), texture: texture.name,
    size: [width, height], frames, step, rays: args.rays, distance: round(distance, 3),
    ground: !!args.ground, cubes: scene.boxes.length, meshTriangles, bakedTexels, aoMean,
    visibleMean: visible.count ? visible.aoMean : 0, occludedPct: visible.occludedPct,
    buriedPct: round((bakedTexels - visible.count) / Math.max(bakedTexels, 1)),
    seconds: round((performance.now() - started) / 1000, 1),
  };
}

// Combine maps and optionally shade the material or pack AO into ORM/LabPBR.
function apply(args) {
  if (args.orm && !args.mer) fail("--orm needs --mer for roughness and metalness");
  const albedo = args.albedo && loadImage(args.albedo), mer = args.mer && loadImage(args.mer);
  const normal = args.normal && loadImage(args.normal);
  const maps = [albedo, mer, normal].filter(Boolean);
  const firstAO = loadGray(args.ao[0]);
  const { width, height } = maps[0] ?? firstAO;
  if (maps.some(map => map.width !== width || map.height !== height)) fail("--albedo, --mer and --normal must share one size");
  const island = islandMask(width, height, albedo, args.alphaThreshold);
  if (!island.includes(1)) fail("--albedo has no texels at or above --alpha-threshold; nothing to shade");

  const first = args.albedo || args.mer || args.normal || args.ao[0];
  const stem = parse(first).name;
  const base = args.albedo ? stem : stem.replace(/_(mer|normal|ao)$/, "");
  const path = join(args.out || dirname(first), args.name || `${base}_occluded`);
  const paths = { ao: path + "_ao.png", mask: path + "_occlusion_mask.png" };
  if (albedo && args.albedoStrength > 0) paths.albedo = path + ".png";
  if (mer && args.roughnessAmount !== 0) paths.mer = path + "_mer.png";
  if (args.orm) paths.orm = path + "_orm.png";
  if (normal) paths.labpbr = path + "_n.png";
  guardOutputs(Object.values(paths), [args.albedo, args.mer, args.normal, args.height, ...args.ao]);

  const ao = resize(firstAO, width, height);
  for (const source of args.ao.slice(1)) {
    const field = resize(loadGray(source), width, height);
    for (let i = 0; i < ao.length; i++) ao[i] *= field[i];
  }
  const tint = paths.albedo && parseColour(args.tint, "--tint");
  const depth = normal && args.height && resize(loadGray(args.height), width, height);
  const orm = args.orm && new Float64Array(4 * ao.length);
  const mask = new Float64Array(ao.length);
  for (let i = 0; i < ao.length; i++) {
    ao[i] = island[i] ? Math.max(ao[i], args.floor) : 1;
    const shade = 1 - ao[i], p = 4 * i;
    mask[i] = clamp(shade * args.maskGain);
    if (tint) {
      for (let c = 0; c < 3; c++) {
        const v = albedo.data[p + c];
        albedo.data[p + c] = blend(v, v * tint[c], shade * args.albedoStrength);
      }
    }
    if (paths.mer) mer.data[p + 2] = clamp(mer.data[p + 2] + shade * args.roughnessAmount);
    if (orm) orm.set([ao[i], mer.data[p + 2], mer.data[p], 1], p);
    if (normal) {
      normal.data[p + 2] = ao[i];
      normal.data[p + 3] = depth ? depth[i] : 1;
    }
  }
  saveGray(paths.ao, { width, height, data: ao });
  saveGray(paths.mask, { width, height, data: mask });
  if (paths.albedo) saveImage(paths.albedo, albedo);
  if (paths.mer) saveImage(paths.mer, mer);
  if (orm) saveImage(paths.orm, { width, height, data: orm, alpha: false });
  if (normal) saveImage(paths.labpbr, { ...normal, alpha: !!depth });
  const { aoMean, aoMin, occludedPct } = stats(ao, island);
  return { command: "apply", outputs: paths, maps: args.ao.length, aoMean, aoMin, occludedPct };
}

const commands = {
  height: {
    run: heightAO, required: ["height", "out"],
    options: {
      height: null, out: null, albedo: null, "alpha-threshold": 8, radius: 8, directions: 8,
      depth: 4, strength: 1, levels: "0,1,1", wrap: false,
    },
  },
  bake: {
    run: bake, required: ["out"],
    options: {
      out: null, texture: null, size: null, step: 0, rays: 48, distance: 0, falloff: 1,
      strength: 1, ground: false, exclude: [], blur: 1, padding: 4, seed: 0,
    },
  },
  apply: {
    run: apply, required: ["ao"],
    options: {
      ao: [], albedo: null, mer: null, normal: null, height: null, "alpha-threshold": 8,
      floor: 0, "albedo-strength": 0, tint: "#000000", "roughness-amount": 0,
      orm: false, "mask-gain": 2, out: null, name: null,
    },
  },
};

function main([command, ...argv]) {
  if ([command, ...argv].some(arg => arg === "--help" || arg === "-h")) return console.log(usage);
  if (!Object.hasOwn(commands, command)) fail("expected height, bake or apply (see --help)");
  const spec = commands[command];
  const { args, positionals } = parseOptions(spec, argv, command === "bake");
  if (command === "bake" && positionals.length !== 1) fail("bake requires one .bbmodel");
  for (const key of ["radius", "directions", "rays", "step", "padding"]) {
    if (key in args && !Number.isSafeInteger(args[key])) fail(`--${key} expects an integer`);
  }
  console.log(JSON.stringify(spec.run(args, ...positionals), null, 2));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error("error:", error.code === "ENOENT" ? "file not found: " + error.path : error.message);
  process.exitCode = 1;
}
