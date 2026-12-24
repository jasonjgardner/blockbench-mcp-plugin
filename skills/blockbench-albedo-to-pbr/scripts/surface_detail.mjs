#!/usr/bin/env node
/**
 * Tileable noise, curvature masks, and edge wear for PBR maps. Run with --help.
 * PNGs are decoded as flat, row-major fields in 0..1 (RGBA or one scalar per
 * texel). The AO CLI shares the image and sampling helpers in this module.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

export const EPSILON = 1e-9;
export const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(value, high));
export const round = (value, digits = 4) => Number(value.toFixed(digits));
export const blend = (original, target, weight) => original + (target - original) * weight;
export const applyLevels = (value, black, white, gamma) =>
  clamp((value - black) / Math.max(white - black, 0.001)) ** (1 / Math.max(gamma, 0.001));

export function fail(message) {
  throw new Error(message);
}

export function parseFloats(text, count, flag) {
  const values = text.split(",").map(part => part.trim() ? Number(part) : NaN);
  if (!values.every(Number.isFinite)) fail(`${flag} expects comma-separated finite numbers`);
  if (count != null && values.length !== count) fail(`${flag} expects ${count} values`);
  return values;
}

export function parseColour(text, flag) {
  const digits = text.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(digits)) fail(`${flag} expects #RRGGBB`);
  return digits.match(/../g).map(pair => parseInt(pair, 16) / 255);
}

function readPng(path, gray) {
  const { width, height, data, alpha, depth, colorType } = PNG.sync.read(readFileSync(path), { skipRescale: true });
  // Indexed images have already been expanded to 8-bit RGBA, regardless of index depth.
  const max = colorType === 3 ? 255 : 2 ** depth - 1;
  const pixels = new Float64Array(gray ? width * height : data.length);
  for (let i = 0; i < pixels.length; i++) pixels[i] = data[gray ? 4 * i : i] / max;
  return { width, height, data: pixels, alpha: !gray && alpha };
}

export const loadGray = path => readPng(path, true);
export const loadImage = path => readPng(path, false);

function writePng(path, { width, height, data }, colorType) {
  const bytes = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data[i] * 255;
  const encoded = PNG.sync.write({ width, height, data: Buffer.from(bytes.buffer) }, {
    inputColorType: colorType === 0 ? 0 : 6, colorType,
  });
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, encoded);
  return path;
}

export const saveGray = (path, image) => writePng(path, image, 0);
export const saveImage = (path, image) => writePng(path, image, image.alpha ? 6 : 2);

/** Check all destinations before writing any file, including aliases of the inputs. */
export function guardOutputs(outputs, inputs) {
  const sources = inputs.filter(Boolean).map(path => statSync(path, { bigint: true }));
  for (const path of outputs) {
    const target = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (target && sources.some(source => source.dev === target.dev && source.ino === target.ino)) {
      fail(`output would overwrite an input (${path}); pass another --out or --name`);
    }
  }
}

function coordinate(i, length, wrap) {
  return wrap ? ((i % length) + length) % length : clamp(i, 0, length - 1);
}

export function islandTap(field, island, width, height, x, y, dx, dy, wrap) {
  const i = coordinate(y + dy, height, wrap) * width + coordinate(x + dx, width, wrap);
  return field[island[i] ? i : y * width + x];
}

/** Separable Gaussian with coverage normalisation to avoid bleeding in atlas gutters. */
export function islandBlur(field, island, width, height, sigma, wrap) {
  if (sigma <= 0) return field;
  const radius = Math.ceil(3 * sigma);
  const weights = Float64Array.from({ length: 2 * radius + 1 }, (_, i) =>
    Math.exp(-0.5 * ((i - radius) / sigma) ** 2));
  const rows = new Float64Array(field.length);
  const coverage = new Float64Array(field.length);
  const out = field.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      for (let dx = -radius; dx <= radius; dx++) {
        const j = y * width + coordinate(x + dx, width, wrap);
        if (!island[j]) continue;
        rows[i] += weights[dx + radius] * field[j];
        coverage[i] += weights[dx + radius];
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!island[i]) continue;
      let sum = 0, weight = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const j = coordinate(y + dy, height, wrap) * width + x;
        sum += weights[dy + radius] * rows[j];
        weight += weights[dy + radius] * coverage[j];
      }
      out[i] = sum / weight;
    }
  }
  return out;
}

/** Mulberry32 for reproducible grain and ray jitter. */
export function randomSource(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

function parseSize(size) {
  if (!/^\d+x\d+$/i.test(size)) fail("pass --size WxH or provide a reference image");
  const [width, height] = size.toLowerCase().split("x").map(Number);
  if (!width || !height) fail("--size expects positive WxH");
  return { width, height };
}

function percentile(sorted, fraction) {
  const pos = (sorted.length - 1) * fraction;
  return blend(sorted[Math.floor(pos)], sorted[Math.ceil(pos)], pos % 1);
}

// Periodic gradient and cellular noise. Wrap lattice indices but leave sample
// coordinates continuous so interpolation across tile edges is seamless.
function lattice(spec, width, height, white = false) {
  const values = parseFloats(spec, null, "--cells").map(Math.round);
  if (values.length > 2 || values.some(n => n < 1)) fail("--cells expects N or NX,NY with values >= 1");
  const [nx, ny = Math.max(1, Math.round(values[0] * height / width))] = values;
  return white ? [nx, ny] : [Math.max(1, Math.min(nx, width >> 1)), Math.max(1, Math.min(ny, height >> 1))];
}

const fade = t => t ** 3 * (t * (t * 6 - 15) + 10);

function gradientSampler(nx, ny, random) {
  const angles = Float64Array.from({ length: nx * ny }, () => random() * 2 * Math.PI);
  const gx = angles.map(Math.cos), gy = angles.map(Math.sin);
  const dot = (i, dx, dy) => gx[i] * dx + gy[i] * dy;
  return (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = (x0 + 1) % nx, y1 = (y0 + 1) % ny;
    const u = x - x0, v = y - y0;
    const top = blend(dot(y0 * nx + x0, u, v), dot(y0 * nx + x1, u - 1, v), fade(u));
    const bottom = blend(dot(y1 * nx + x0, u, v - 1), dot(y1 * nx + x1, u - 1, v - 1), fade(u));
    return blend(top, bottom, fade(v)) * Math.SQRT2;
  };
}

function worleySampler(nx, ny, random, cells) {
  const points = Float64Array.from({ length: nx * ny * 2 }, random);
  return (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    let nearest = Infinity, second = Infinity;
    for (let j = y0 - 1; j <= y0 + 1; j++) {
      for (let i = x0 - 1; i <= x0 + 1; i++) {
        const p = 2 * (((j + ny) % ny) * nx + (i + nx) % nx);
        const d = Math.hypot(x - i - points[p], y - j - points[p + 1]);
        if (d < nearest) {
          second = nearest;
          nearest = d;
        } else if (d < second) second = d;
      }
    }
    return cells ? second - nearest : nearest;
  };
}

function buildNoise(width, height, cells, { type = "fbm", seed, octaves = 4, persistence = 0.5, lacunarity = 2 }) {
  const random = randomSource(seed);
  if (type === "white") {
    return { field: Float64Array.from({ length: width * height }, random), octavesUsed: 1 };
  }
  const field = new Float64Array(width * height);
  const cellular = type === "worley" || type === "cells";
  let octavesUsed = 0;
  for (let o = 0; o < (cellular ? 1 : Math.max(1, octaves)); o++) {
    const [nx, ny] = cells.map(n => Math.max(1, Math.round(n * lacunarity ** o)));
    if (o > 0 && (nx > width / 2 || ny > height / 2)) break;
    const sample = cellular ? worleySampler(nx, ny, random, type === "cells") : gradientSampler(nx, ny, random);
    const weight = persistence ** o;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const n = sample((x + 0.5) / width * nx, (y + 0.5) / height * ny);
        const shaped = type === "ridged" ? 1 - Math.abs(n) : type === "turbulence" ? Math.abs(n) : n;
        field[y * width + x] += shaped * weight;
      }
    }
    octavesUsed++;
  }
  let low = Infinity, high = -Infinity;
  for (const v of field) {
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  const span = Math.max(high - low, EPSILON);
  for (let i = 0; i < field.length; i++) field[i] = (field[i] - low) / span;
  return { field, octavesUsed };
}

function noise(args) {
  const { width, height } = args.like ? loadGray(args.like) : parseSize(args.size);
  guardOutputs([args.out], [args.like]);
  const { type, seed } = args;
  if (!["fbm", "turbulence", "ridged", "worley", "cells", "white"].includes(type)) {
    fail("--type expects fbm, turbulence, ridged, worley, cells or white");
  }
  const levels = parseFloats(args.levels, 3, "--levels");
  const cells = lattice(args.cells, width, height, type === "white");
  const { field, octavesUsed } = buildNoise(width, height, cells, args);
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    field[i] = applyLevels(args.invert ? 1 - field[i] : field[i], ...levels);
    sum += field[i];
  }
  const mean = sum / field.length;
  const variance = field.reduce((acc, n) => acc + (n - mean) ** 2, 0) / field.length;
  return {
    command: "noise", out: saveGray(args.out, { width, height, data: field }),
    size: [width, height], type, cells, octavesUsed, seed, mean: round(mean), std: round(Math.sqrt(variance)),
  };
}

// Map sets for detail and wear. Noise and masks may tile, but the material
// channels themselves must have identical dimensions.
function fit(path, width, height, flag) {
  const tile = loadGray(path);
  if (tile.width === width && tile.height === height) return tile.data;
  if (width % tile.width || height % tile.height) {
    fail(`${flag} is ${tile.width}x${tile.height}; expected ${width}x${height} or a size that tiles into it`);
  }
  const result = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    const offset = (y % tile.height) * tile.width;
    const row = tile.data.subarray(offset, offset + tile.width);
    for (let x = 0; x < width; x += tile.width) result.set(row, y * width + x);
  }
  return result;
}

export function islandMask(width, height, albedo, threshold) {
  const island = new Uint8Array(width * height);
  if (!albedo) return island.fill(1);
  if (width !== albedo.width || height !== albedo.height) fail("--albedo must match the source map's size");
  for (let i = 0; i < island.length; i++) island[i] = albedo.data[4 * i + 3] * 255 >= threshold;
  return island;
}

function loadMaps(args) {
  const maps = {};
  if (args.albedo) maps.albedo = loadImage(args.albedo);
  if (args.mer) maps.mer = loadImage(args.mer);
  if (args.height) maps.height = loadGray(args.height);
  const images = Object.values(maps);
  if (!images.length) fail("pass at least one of --albedo, --mer, --height");
  const { width, height } = images[0];
  if (images.some(m => m.width !== width || m.height !== height)) fail("--albedo, --mer and --height must share one size");
  const island = islandMask(width, height, maps.albedo, args.alphaThreshold);
  const islandTexels = island.reduce((sum, n) => sum + n, 0);
  if (!islandTexels) fail("--albedo has no texels at or above --alpha-threshold; nothing to edit");
  const mask = args.mask ? fit(args.mask, width, height, "--mask") : island;
  for (let i = 0; i < mask.length; i++) if (!island[i]) mask[i] = 0;
  return { width, height, maps, mask, islandTexels };
}

/** Include unedited inputs under the new stem so the next pass can use all channels. */
function writeMaps(args, maps, changed, masks) {
  const first = parse(args.albedo || args.mer || args.height);
  const base = args.albedo ? first.name : first.name.replace(/_(mer|height)$/, "");
  const name = args.name || `${base}_${masks ? "worn" : "detail"}`;
  if (/[\\/]/.test(name)) fail("--name expects a filename stem; use --out for a directory");
  const target = suffix => join(args.out || first.dir, `${name}${suffix}.png`);
  const outputs = {}, maskPaths = {};
  for (const key of Object.keys(maps)) outputs[key] = target(key === "albedo" ? "" : `_${key}`);
  for (const key of Object.keys(masks ?? {})) maskPaths[key] = target(`_${key}_mask`);
  guardOutputs([...Object.values(outputs), ...Object.values(maskPaths)],
    [args.albedo, args.mer, args.height, args.noise, args.mask, args.curvature]);
  for (const [key, path] of Object.entries(outputs)) {
    if (key === "height") saveGray(path, maps[key]);
    else saveImage(path, maps[key]);
  }
  for (const [key, path] of Object.entries(maskPaths)) saveGray(path, masks[key]);
  const unchanged = Object.keys(maps).filter(key => !changed.includes(key));
  return { outputs, unchanged, ...(masks && { masks: maskPaths }) };
}

function detail(args) {
  const { width, height, maps, mask, islandTexels } = loadMaps(args);
  const field = fit(args.noise, width, height, "--noise");
  const weight = mask.reduce((sum, v) => sum + v, 0);
  if (!weight) fail("--mask leaves no texels to edit");
  const mean = field.reduce((sum, n, i) => sum + n * mask[i], 0) / weight;
  const changed = [];
  if (maps.mer && args.roughnessAmount) changed.push("mer");
  if (maps.height && args.heightAmount) changed.push("height");
  if (maps.albedo && args.albedoAmount) changed.push("albedo");
  if (!changed.length) fail("nothing to do: pair --mer/--height/--albedo with --roughness-amount/--height-amount/--albedo-amount");
  for (let i = 0; i < field.length; i++) {
    const signed = (field[i] - mean) * 2 * mask[i];
    if (maps.mer) maps.mer.data[4 * i + 2] += signed * args.roughnessAmount;
    if (maps.height) maps.height.data[i] += signed * args.heightAmount;
    if (maps.albedo) {
      for (let c = 0; c < 3; c++) maps.albedo.data[4 * i + c] *= 1 + signed * args.albedoAmount;
    }
  }
  return {
    command: "detail", ...writeMaps(args, maps, changed), islandTexels, noiseMean: round(mean),
    amounts: { roughness: args.roughnessAmount, height: args.heightAmount, albedo: args.albedoAmount },
  };
}

// Curvature from texture relief and optional cube face borders.
function reliefField(source, island, sigma, args) {
  const { width, height, data } = source;
  const field = new Float64Array(width * height);
  const blur = values => islandBlur(values, island, width, height, sigma, args.wrap);
  const component = channel => blur(field.map((_, i) => 2 * data[i * 4 + channel] - 1));
  const horizontal = args.normal ? component(0) : blur(data);
  const vertical = args.normal ? component(1) : horizontal;
  const sign = args.convention === "opengl" ? -1 : 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!island[i]) continue;
      const right = islandTap(horizontal, island, width, height, x, y, 1, 0, args.wrap);
      const left = islandTap(horizontal, island, width, height, x, y, -1, 0, args.wrap);
      const down = islandTap(vertical, island, width, height, x, y, 0, 1, args.wrap);
      const up = islandTap(vertical, island, width, height, x, y, 0, -1, args.wrap);
      // Normal divergence or negative height Laplacian. Positive means convex.
      field[i] = args.normal
        ? 0.5 * (right - left + sign * (down - up))
        : 4 * horizontal[i] - (right + left + down + up);
    }
  }
  return field;
}

function loadFaceRects(path) {
  const data = JSON.parse(readFileSync(path, "utf8"));
  const regions = Array.isArray(data) ? data : data?.regions;
  if (!Array.isArray(regions)) fail('--face-rects expects a list of rectangles or an object with a "regions" list');
  return regions.filter(r => !r?.polygon).map(region => {
    const rect = Array.isArray(region) ? region : region?.texels;
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) {
      fail("--face-rects expects [x1, y1, x2, y2] rectangles in texels");
    }
    return rect;
  });
}

function addFaceEdges(field, width, height, rects, edgeWidth) {
  for (const rect of rects) {
    const [x1, y1, x2, y2] = rect.map(Math.round);
    const left = Math.min(x1, x2), right = Math.max(x1, x2);
    const top = Math.min(y1, y2), bottom = Math.max(y1, y2);
    // Measure from the actual sides, even when they extend outside the atlas.
    for (let y = Math.max(top, 0); y < Math.min(bottom, height); y++) {
      for (let x = Math.max(left, 0); x < Math.min(right, width); x++) {
        const depth = Math.min(x - left, right - 1 - x, y - top, bottom - 1 - y);
        const ramp = 1 - depth / Math.max(edgeWidth, EPSILON);
        if (ramp > 0) field[y * width + x] = Math.max(field[y * width + x], ramp);
      }
    }
  }
}

function curvature(args) {
  if (args.normal && args.height) fail("pass --normal or --height, not both");
  if (!args.normal && !args.height && !args.faceRects) fail("pass --normal, --height and/or --face-rects");
  if (!["directx", "opengl"].includes(args.convention)) fail("--convention expects directx or opengl");
  guardOutputs([args.out], [args.normal, args.height, args.albedo, args.faceRects]);
  const source = args.normal ? loadImage(args.normal) : args.height ? loadGray(args.height) : null;
  const albedo = args.albedo && loadImage(args.albedo);
  const { width, height } = source ?? albedo ?? parseSize(args.size);
  const island = islandMask(width, height, albedo, args.alphaThreshold);
  const radii = source ? parseFloats(args.radius, null, "--radius") : [];
  const scales = [];
  const signed = new Float64Array(width * height);
  for (const sigma of radii) {
    const field = reliefField(source, island, sigma, args);
    let scale = 1;
    if (!args.noNormalize) {
      const active = field.map(Math.abs).filter(v => v > 1e-6).sort();
      scale = active.length ? percentile(active, 0.95) : 0;
    }
    scales.push(round(scale, 5));
    if (scale < 1e-3) continue;
    for (let i = 0; i < field.length; i++) {
      signed[i] += args.noNormalize ? field[i] : clamp(field[i] / scale, -1, 1);
    }
  }
  if (radii.length) {
    for (let i = 0; i < signed.length; i++) signed[i] = clamp(signed[i] * args.gain / radii.length, -1, 1);
  }
  const rects = args.faceRects ? loadFaceRects(args.faceRects) : [];
  addFaceEdges(signed, width, height, rects, args.edgeWidth);
  let islandTexels = 0, convex = 0, concave = 0;
  for (let i = 0; i < signed.length; i++) {
    if (island[i]) {
      islandTexels++;
      if (signed[i] > 0.25) convex++;
      if (signed[i] < -0.25) concave++;
    } else signed[i] = 0;
    signed[i] = (128 + signed[i] * 127) / 255;
  }
  return {
    command: "curvature", out: saveGray(args.out, { width, height, data: signed }),
    source: args.normal ? "normal" : args.height ? "height" : "face-rects",
    radii, scales, faceRects: rects.length, islandTexels,
    convexPct: round(convex / Math.max(islandTexels, 1)), concavePct: round(concave / Math.max(islandTexels, 1)),
  };
}

function stretch(field) {
  const sorted = field.slice().sort();
  const low = percentile(sorted, 0.05), high = percentile(sorted, 0.95);
  if (high - low < 1e-6) return field.fill(1);
  for (let i = 0; i < field.length; i++) field[i] = clamp((field[i] - low) / (high - low));
  return field;
}

function wear(args) {
  const { width, height, maps, mask, islandTexels } = loadMaps(args);
  const field = fit(args.curvature, width, height, "--curvature");
  const noiseMap = args.noise && stretch(fit(args.noise, width, height, "--noise"));
  const changed = new Set();
  const masks = {}, percentages = {};
  for (const side of ["cavity", "edge"]) {
    const isEdge = side === "edge";
    const threshold = args[side + "Threshold"], softness = args[side + "Softness"];
    const breakup = args[side + "Breakup"], amount = args[side + "Albedo"];
    const depth = args[side + "Depth"], metal = args[side + "Metal"], roughness = args[side + "Roughness"];
    const colour = parseColour(args[side + "Color"], `--${side}-color`);
    const low = Math.max(threshold - softness, 0), high = Math.max(threshold + softness, EPSILON);
    let grain = noiseMap;
    if (breakup && !grain) {
      const cells = lattice(args.breakupCells, width, height);
      grain = stretch(buildNoise(width, height, cells, { seed: args.seed + (isEdge ? 0 : 1) }).field);
    }
    if (maps.albedo && amount) changed.add("albedo");
    if (maps.mer && (roughness != null || metal != null)) changed.add("mer");
    if (maps.height && depth) changed.add("height");
    const data = new Float64Array(field.length);
    let covered = 0;
    for (let i = 0; i < field.length; i++) {
      const signed = clamp((field[i] * 255 - 128) / 127, -1, 1);
      const drive = Math.max(isEdge ? signed : -signed, 0);
      if (!drive || !mask[i]) continue;
      const broken = breakup ? drive * (1 - breakup * (1 - grain[i])) : drive;
      const t = clamp((broken - low) / Math.max(high - low, EPSILON));
      const weight = t * t * (3 - 2 * t) * mask[i];
      data[i] = weight;
      if (weight >= 0.5) covered++;
      if (maps.albedo && amount) {
        const rgb = maps.albedo.data;
        for (let c = 0; c < 3; c++) rgb[4 * i + c] = blend(rgb[4 * i + c], colour[c], weight * amount);
      }
      if (maps.mer) {
        const mer = maps.mer.data;
        if (roughness != null) mer[4 * i + 2] = blend(mer[4 * i + 2], roughness, weight);
        if (metal != null && weight >= 0.5) mer[4 * i] = metal;
      }
      if (maps.height) maps.height.data[i] -= depth * weight;
    }
    masks[side] = { width, height, data };
    percentages[side + "Pct"] = round(covered / islandTexels);
  }
  return { command: "wear", ...writeMaps(args, maps, [...changed], masks), islandTexels, ...percentages };
}

// A string or number sets the default for that option. null denotes a path
// or string without a default, undefined an optional numeric override.
const mapOptions = { albedo: null, mer: null, height: null, mask: null, "alpha-threshold": 8, out: null, name: null };
const commands = {
  noise: {
    run: noise,
    required: ["out"],
    options: {
      size: null, like: null, out: null, type: "fbm", cells: "4", octaves: 4,
      persistence: 0.5, lacunarity: 2, seed: 0, invert: false, levels: "0,1,1",
    },
  },
  detail: {
    run: detail,
    required: ["noise"],
    options: { ...mapOptions, noise: null, "roughness-amount": 0, "height-amount": 0, "albedo-amount": 0 },
  },
  curvature: {
    run: curvature,
    required: ["out"],
    options: {
      normal: null, height: null, "face-rects": null, "edge-width": 1, albedo: null, "alpha-threshold": 8,
      size: null, radius: "0", gain: 1, "no-normalize": false, convention: "directx", wrap: false, out: null,
    },
  },
  wear: {
    run: wear,
    required: ["curvature"],
    options: {
      ...mapOptions, curvature: null, noise: null, "breakup-cells": "6", seed: 0,
      "edge-threshold": 0.35, "edge-softness": 0.1, "edge-breakup": 1,
      "cavity-threshold": 0.35, "cavity-softness": 0.15, "cavity-breakup": 0.5,
      "edge-albedo": 0, "edge-color": "#ffffff", "cavity-albedo": 0, "cavity-color": "#000000",
      "edge-roughness": undefined, "edge-metal": undefined, "cavity-roughness": undefined, "cavity-metal": undefined,
      "edge-depth": 0, "cavity-depth": 0,
    },
  },
};

function main([command, ...argv]) {
  const spec = Object.hasOwn(commands, command) ? commands[command] : null;
  if (["--help", "-h"].includes(command) || argv.includes("--help") || argv.includes("-h")) {
    console.log(`Usage: node surface_detail.mjs <command> [options]
  noise     --size WxH | --like image.png --out grain.png [--type fbm --cells 4]
  detail    --noise grain.png --mer m.png --roughness-amount 0.12 [other maps and amounts]
  curvature --normal n.png | --height h.png | --face-rects layout.json --size WxH --out c.png
  wear      --curvature c.png [--albedo a.png] [--mer m.png] [--height h.png] [edits]
For examples and flag descriptions see references/surface-detail-and-wear.md.`);
    if (spec) for (const [key, value] of Object.entries(spec.options)) {
      console.log(`  --${key}${value == null || value === false ? "" : " (default " + value + ")"}`);
    }
    return;
  }
  if (!spec) fail("expected noise, detail, curvature or wear (see --help)");
  const { args } = parseOptions(spec, argv);
  console.log(JSON.stringify(spec.run(args), null, 2));
}

/** Parse the shared CLI option format. An array default accepts repeated string flags. */
export function parseOptions(spec, argv, allowPositionals = false) {
  const options = {};
  for (const [key, value] of Object.entries(spec.options)) {
    options[key] = { type: typeof value === "boolean" ? "boolean" : "string", multiple: Array.isArray(value) };
  }
  // parseArgs treats a separate negative number as a flag. Allow e.g. --cavity-depth -0.02.
  const tokens = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (options[arg.slice(2)]?.type === "string" && /^-[.\d]/.test(argv[i + 1])) tokens.push(arg + "=" + argv[++i]);
    else tokens.push(arg);
  }
  const { values, positionals } = parseArgs({ args: tokens, options, allowPositionals });
  for (const key of spec.required ?? []) if (!values[key]) fail(`--${key} is required`);
  const args = {};
  for (const [key, fallback] of Object.entries(spec.options)) {
    let value = values[key] ?? fallback;
    if (value != null && (typeof fallback === "number" || fallback === undefined)) {
      if (!String(value).trim() || !Number.isFinite(Number(value))) fail(`--${key} expects a finite number`);
      value = Number(value);
      if (["octaves", "seed", "alpha-threshold"].includes(key) && !Number.isSafeInteger(value)) {
        fail(`--${key} expects an integer`);
      }
    }
    args[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  return { args, positionals };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error("error:", error.code === "ENOENT" ? "file not found: " + error.path : error.message);
    process.exitCode = 1;
  }
}
