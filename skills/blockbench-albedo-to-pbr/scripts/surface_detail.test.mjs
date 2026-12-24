/** Run with `bun test <this file>` with Node.js and pngjs installed. */
import { PNG } from "pngjs";
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = mkdtempSync(join(tmpdir(), "blockbench-surface-detail-test-"));
const script = fileURLToPath(new URL("./surface_detail.mjs", import.meta.url));
const SIZE = 32;
/** Raised plateau spanning texels 8..23 on both axes of the 32x32 fixtures. */
const PLATEAU = [8, 24];

afterAll(() => {
  const target = resolve(workspace);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("blockbench-surface-detail-test-")) {
    throw new Error("Refusing cleanup outside the test's temporary directory");
  }
  rmSync(target, { recursive: true, force: true });
});

function invoke(args) {
  return Bun.spawnSync(["node", script, ...args]);
}

function run(...args) {
  const result = invoke(args);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

const read = path => PNG.sync.read(readFileSync(path));
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
function std(values) {
  const average = mean(values);
  return Math.sqrt(mean(values.map(v => (v - average) ** 2)));
}

function channel(image, c = 0) {
  return Array.from({ length: image.width * image.height }, (_, i) => image.data[i * 4 + c]);
}

/** Channel values at [x, y] points, plus per-channel mean and standard deviation. */
function inspect(path, points = []) {
  const image = read(path);
  const channels = [0, 1, 2, 3].map(c => channel(image, c));
  return {
    points: points.map(([x, y]) => channels.map(values => values[y * image.width + x])),
    mean: channels.map(mean),
    std: channels.map(std),
  };
}

function fixture(name, pixel, colorType = 6) {
  const path = join(workspace, name + ".png");
  const image = new PNG({ width: SIZE, height: SIZE });
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const value = pixel(x, y);
      const rgba = Array.isArray(value) ? [...value, 255].slice(0, 4) : [value, value, value, 255];
      image.data.set(rgba, (y * SIZE + x) * 4);
    }
  }
  writeFileSync(path, PNG.sync.write(image, { colorType }));
  return path;
}

const [a, b] = PLATEAU;
const elevation = (x, y) => x >= a && x < b && y >= a && y < b ? 200 : 50;
const normal = sign => (x, y) => {
  const dx = (elevation(x - 1, y) - elevation(x + 1, y)) / 255;
  const dy = sign * (elevation(x, y - 1) - elevation(x, y + 1)) / 255;
  const length = Math.hypot(dx, dy, 1);
  return [dx, dy, 1].map(v => Math.round((v / length + 1) * 127.5));
};
const maps = {
  height: fixture("height", elevation, 0),
  normal_dx: fixture("normal_dx", normal(1), 2),
  normal_gl: fixture("normal_gl", normal(-1), 2),
  albedo: fixture("albedo", x => [120, 120, 120, x < 4 ? 0 : 255]),
  mer: fixture("mer", () => [0, 0, 128], 2),
};
/** Just inside the plateau's left edge, just outside it, and its flat centre. */
const RIM = [[8, 16], [7, 16], [16, 16]];

test("noise is deterministic per seed and tiles across both borders", () => {
  const out = seed => join(workspace, `fbm_${seed}.png`);
  run("noise", "--size", "64x64", "--cells", "4", "--seed", "3", "--out", out(3));
  run("noise", "--size", "64x64", "--cells", "4", "--seed", "4", "--out", out(4));
  const repeat = join(workspace, "fbm_3_again.png");
  run("noise", "--size", "64x64", "--cells", "4", "--seed", "3", "--out", repeat);
  const image = read(out(3));
  const values = channel(image), { width, height } = image;
  const seamX = Array.from({ length: height }, (_, y) =>
    Math.abs(values[y * width] - values[y * width + width - 1]));
  const seamY = Array.from({ length: width }, (_, x) =>
    Math.abs(values[x] - values[(height - 1) * width + x]));
  const interior = values.map((v, i) => Math.abs(v - values[i - 1])).filter((_, i) => i % width);
  expect(image.data.equals(read(repeat).data)).toBe(true);
  expect(image.data.equals(read(out(4)).data)).toBe(false);
  expect([Math.min(...values), Math.max(...values)]).toEqual([0, 255]);
  expect(mean(seamX)).toBeLessThan(mean(interior) * 2);
  expect(mean(seamY)).toBeLessThan(mean(interior) * 2);
});

test("every noise type writes a full-size image and drops aliasing octaves", () => {
  const reports = ["fbm", "turbulence", "ridged", "worley", "cells", "white"].map(type =>
    run("noise", "--size", "16x16", "--type", type, "--cells", "4", "--octaves", "6", "--out", join(workspace, `type_${type}.png`)));
  expect(reports.map(report => report.size)).toEqual(reports.map(() => [16, 16]));
  expect(reports[0].octavesUsed).toBe(2);
});

test("height curvature is convex on the plateau rim, concave at its foot, flat inside", () => {
  const out = join(workspace, "curv_height.png");
  const report = run("curvature", "--height", maps.height, "--out", out);
  const [inside, outside, centre] = inspect(out, RIM).points.map(point => point[0]);
  expect(inside).toBeGreaterThan(200);
  expect(outside).toBeLessThan(56);
  expect(centre).toBe(128);
  expect(report.convexPct).toBeGreaterThan(0);
  expect(report.concavePct).toBeGreaterThan(0);
});

test("normal curvature has the same sign under both green conventions", () => {
  const signs = [["directx", maps.normal_dx], ["opengl", maps.normal_gl]].map(([convention, normal]) => {
    const out = join(workspace, `curv_${convention}.png`);
    run("curvature", "--normal", normal, "--convention", convention, "--out", out);
    return inspect(out, [...RIM, [16, 8], [16, 7]]).points.map(point => Math.sign(point[0] - 128));
  });
  expect(signs[0]).toEqual([1, -1, 0, 1, -1]);
  expect(signs[1]).toEqual(signs[0]);
});

test("face rectangles mark cube edges convex and skip mesh polygons", () => {
  const layout = join(workspace, "layout.json");
  writeFileSync(layout, JSON.stringify({ regions: [{ name: "cube/north", texels: [4, 4, 12, 12] }, { name: "mesh/f", texels: [16, 16, 30, 30], polygon: true }] }));
  const out = join(workspace, "curv_rects.png");
  const report = run("curvature", "--face-rects", layout, "--size", "32x32", "--edge-width", "2", "--out", out);
  const [border, second, interior, polygon] = inspect(out, [[4, 8], [5, 8], [8, 8], [16, 20]]).points.map(point => point[0]);
  expect(report.faceRects).toBe(1);
  expect(border).toBe(255);
  expect(second).toBeGreaterThan(128);
  expect(second).toBeLessThan(255);
  expect(interior).toBe(128);
  expect(polygon).toBe(128);
});

test("wear edits only worn island texels and switches metalness", () => {
  const curvature = join(workspace, "wear_curv.png");
  run("curvature", "--height", maps.height, "--out", curvature);
  const report = run("wear", "--curvature", curvature, "--albedo", maps.albedo, "--mer", maps.mer, "--height", maps.height,
    "--edge-breakup", "0", "--cavity-breakup", "0", "--edge-albedo", "1", "--edge-color", "#ff0000",
    "--edge-roughness", "0.2", "--edge-metal", "1", "--cavity-roughness", "1", "--edge-depth", "0.2",
    "--out", join(workspace, "worn"), "--name", "plate");
  expect(report.edgePct).toBeGreaterThan(0);
  expect(report.edgePct).toBeLessThan(0.2);

  const [edge, centre, gutter] = inspect(report.masks.edge, [[8, 16], [16, 16], [2, 8]]).points.map(point => point[0]);
  expect([edge, centre, gutter]).toEqual([255, 0, 0]);

  const [merEdge, merFoot, merCentre] = inspect(report.outputs.mer, RIM).points;
  expect(merEdge.slice(0, 3)).toEqual([255, 0, 51]);
  expect(merFoot.slice(0, 3)).toEqual([0, 0, 255]);
  expect(merCentre.slice(0, 3)).toEqual([0, 0, 128]);

  const [albedoEdge, albedoCentre, albedoGutter] = inspect(report.outputs.albedo, [[8, 16], [16, 16], [2, 16]]).points;
  expect(albedoEdge).toEqual([255, 0, 0, 255]);
  expect(albedoCentre).toEqual([120, 120, 120, 255]);
  expect(albedoGutter[3]).toBe(0);

  const [heightEdge, heightCentre] = inspect(report.outputs.height, [[8, 16], [16, 16]]).points.map(point => point[0]);
  expect(heightEdge).toBe(149);
  expect(heightCentre).toBe(200);
});

test("wear leaves off-island texels out of the masks", () => {
  const curvature = join(workspace, "rect_curv.png");
  const layout = join(workspace, "full.json");
  writeFileSync(layout, JSON.stringify([[0, 0, 32, 32]]));
  run("curvature", "--face-rects", layout, "--albedo", maps.albedo, "--out", curvature);
  const report = run("wear", "--curvature", curvature, "--albedo", maps.albedo, "--edge-breakup", "0", "--edge-albedo", "0.5",
    "--out", join(workspace, "island"), "--name", "island");
  const [gutter, border] = inspect(report.masks.edge, [[0, 16], [31, 16]]).points.map(point => point[0]);
  expect(gutter).toBe(0);
  expect(border).toBe(255);
});

test("wear and detail refuse to overwrite an input", () => {
  const curvature = join(workspace, "guard_curv.png");
  run("curvature", "--height", maps.height, "--out", curvature);
  const noise = join(workspace, "guard_noise.png");
  run("noise", "--size", "32x32", "--out", noise);
  const attempts = [
    ["wear", "--curvature", curvature, "--albedo", maps.albedo, "--edge-albedo", "0.5"],
    ["detail", "--noise", noise, "--albedo", maps.albedo, "--albedo-amount", "0.1"],
  ].map(args => invoke([...args, "--out", workspace, "--name", "albedo"]));
  expect(attempts.map(result => result.exitCode === 0)).toEqual([false, false]);
  expect(attempts.every(result => result.stderr.toString().includes("overwrite an input"))).toBe(true);
  expect(inspect(maps.albedo, [[16, 16]]).points[0]).toEqual([120, 120, 120, 255]);
});

test("no command writes over a file it reads, and a refused wear leaves no masks behind", () => {
  const curvature = join(workspace, "keep_curv.png");
  run("curvature", "--height", maps.height, "--out", curvature);
  const noise = join(workspace, "keep_noise.png");
  run("noise", "--size", "32x32", "--out", noise);
  const before = [curvature, noise, maps.height].map(path => inspect(path).mean);
  const attempts = [
    ["noise", "--like", noise, "--out", noise],
    ["curvature", "--height", maps.height, "--out", maps.height],
    ["detail", "--noise", noise, "--albedo", maps.albedo, "--albedo-amount", "0.1", "--out", workspace, "--name", "keep_noise"],
    ["wear", "--curvature", curvature, "--albedo", maps.albedo, "--edge-albedo", "0.5", "--out", workspace, "--name", "keep_curv"],
    ["wear", "--curvature", curvature, "--albedo", maps.albedo, "--edge-albedo", "0.5", "--out", workspace, "--name", "albedo"],
  ].map(args => invoke([...args]));
  expect(attempts.map(result => result.exitCode === 0)).toEqual(attempts.map(() => false));
  expect([curvature, noise, maps.height].map(path => inspect(path).mean)).toEqual(before);
  expect(existsSync(join(workspace, "albedo_edge_mask.png"))).toBe(false);
});

test("maps that a pass does not edit are still written, so passes chain", () => {
  const curvature = join(workspace, "chain_curv.png");
  run("curvature", "--height", maps.height, "--out", curvature);
  const report = run("wear", "--curvature", curvature, "--albedo", maps.albedo, "--mer", maps.mer, "--height", maps.height,
    "--edge-roughness", "0.2", "--out", join(workspace, "chain"), "--name", "chain");
  expect(Object.keys(report.outputs).sort()).toEqual(["albedo", "height", "mer"]);
  expect(report.unchanged.sort()).toEqual(["albedo", "height"]);
  expect(inspect(report.outputs.height).mean).toEqual(inspect(maps.height).mean);
  expect(inspect(report.outputs.albedo, [[2, 8]]).points[0]).toEqual([120, 120, 120, 0]);

  const missing = invoke(["wear", "--curvature", join(workspace, "absent.png"), "--mer", maps.mer, "--edge-roughness", "0.2"]);
  expect(missing.exitCode).not.toBe(0);
  expect(missing.stderr.toString()).toContain("file not found");
  expect(missing.stderr.toString().trim()).toMatch(/^error: file not found: [^\n]+$/);
});

test("a threshold below its softness still leaves flat texels unworn", () => {
  const curvature = join(workspace, "low_curv.png");
  run("curvature", "--height", maps.height, "--out", curvature);
  const report = run("wear", "--curvature", curvature, "--albedo", maps.albedo, "--edge-threshold", "0.05", "--cavity-threshold", "0.05",
    "--edge-albedo", "1", "--edge-color", "#ff0000", "--cavity-albedo", "1", "--out", join(workspace, "low"), "--name", "low");
  expect(inspect(report.masks.edge, [[16, 16]]).points[0][0]).toBe(0);
  expect(inspect(report.masks.cavity, [[16, 16]]).points[0][0]).toBe(0);
  expect(inspect(report.outputs.albedo, [[16, 16]]).points[0]).toEqual([120, 120, 120, 255]);
});

test("a lattice finer than the image is capped instead of collapsing to black", () => {
  const out = join(workspace, "fine.png");
  const report = run("noise", "--size", "8x8", "--cells", "16", "--out", out);
  expect(report.cells).toEqual([4, 4]);
  expect(inspect(out).std[0]).toBeGreaterThan(20);
});

test("detail keeps the mean inside a mask and leaves the rest alone", () => {
  const noise = join(workspace, "mask_noise.png");
  run("noise", "--size", "32x32", "--cells", "1", "--seed", "5", "--out", noise);
  const mask = fixture("half_mask", x => x >= SIZE / 2 ? 255 : 0, 0);
  const report = run("detail", "--noise", noise, "--mer", maps.mer, "--mask", mask, "--roughness-amount", "0.2",
    "--out", join(workspace, "masked"), "--name", "masked");
  const blue = channel(read(report.outputs.mer), 2);
  const inside = blue.filter((_, i) => i % SIZE >= SIZE / 2);
  const outside = blue.filter((_, i) => i % SIZE < SIZE / 2);
  expect(Math.abs(mean(inside) - 128)).toBeLessThan(1);
  expect(std(inside)).toBeGreaterThan(3);
  expect([Math.min(...outside), Math.max(...outside)]).toEqual([128, 128]);
});

test("face rectangles reject input without a region list and ignore sides clipped by the image", () => {
  const raw = join(workspace, "raw_inspection.json");
  writeFileSync(raw, JSON.stringify({ cubes: [] }));
  const rejected = invoke(["curvature", "--face-rects", raw, "--size", "32x32", "--out", join(workspace, "raw.png")]);
  expect(rejected.exitCode).not.toBe(0);

  const clipped = join(workspace, "clipped.json");
  writeFileSync(clipped, JSON.stringify([[24, 8, 40, 16]]));
  const out = join(workspace, "clipped.png");
  run("curvature", "--face-rects", clipped, "--size", "32x32", "--out", out);
  const [realEdge, imageBorder] = inspect(out, [[24, 12], [31, 12]]).points.map(point => point[0]);
  expect(realEdge).toBe(255);
  expect(imageBorder).toBe(128);
});

test("detail adds variation without moving the mean and skips the gutter", () => {
  const noise = join(workspace, "detail_noise.png");
  run("noise", "--size", "16x16", "--type", "white", "--seed", "9", "--out", noise);
  const report = run("detail", "--noise", noise, "--albedo", maps.albedo, "--mer", maps.mer, "--height", maps.height,
    "--roughness-amount", "0.2", "--height-amount", "0.05", "--albedo-amount", "0.1",
    "--out", join(workspace, "detail"), "--name", "grainy");
  const mer = inspect(report.outputs.mer, [[2, 8]]);
  expect(Math.abs(mer.mean[2] - 128)).toBeLessThan(2);
  expect(mer.std[2]).toBeGreaterThan(10);
  expect(mer.mean[0]).toBe(0);
  expect(mer.points[0].slice(0, 3)).toEqual([0, 0, 128]);
  expect(inspect(report.outputs.albedo, [[2, 8]]).points[0]).toEqual([120, 120, 120, 0]);
  const before = channel(read(maps.height));
  const change = channel(read(report.outputs.height)).map((v, i) => Math.abs(v - before[i]));
  expect(mean(change.filter((_, i) => i % SIZE >= 4))).toBeGreaterThan(2);
  expect(Math.max(...change.filter((_, i) => i % SIZE < 4))).toBe(0);
});

test("a 16-bit relief step smaller than one 8-bit level still produces curvature", () => {
  const path = join(workspace, "height16.png");
  const data = Uint16Array.from({ length: SIZE * SIZE }, (_, i) =>
    elevation(i % SIZE, Math.floor(i / SIZE)) === 200 ? 32896 : 32768);
  writeFileSync(path, PNG.sync.write({ width: SIZE, height: SIZE, data }, {
    bitDepth: 16, inputColorType: 0, colorType: 0,
  }));
  const out = join(workspace, "curv16.png");
  const report = run("curvature", "--height", path, "--out", out);
  expect(report.scales[0]).toBeCloseTo(128 / 65535, 5);
  expect(inspect(out, RIM).points.map(p => p[0])).toEqual([255, 1, 128]);
});

test("multiple wrapped blur radii ignore off-island height changes", () => {
  const height = fixture("hidden_height", x => x < 4 ? 255 : 80, 0);
  const out = join(workspace, "curv_hidden.png");
  const report = run("curvature", "--height", height, "--albedo", maps.albedo,
    "--wrap", "--radius", "0,1,2", "--out", out);
  expect(report.scales).toEqual([0, 0, 0]);
  expect(channel(read(out)).every(v => v === 128)).toBe(true);
});

test("negative cavity depth fills grooves without changing ridges", () => {
  const curvature = join(workspace, "fill_curv.png");
  run("curvature", "--height", maps.height, "--out", curvature);
  const report = run("wear", "--curvature", curvature, "--height", maps.height,
    "--cavity-breakup", "0", "--cavity-depth", "-0.2", "--name", "filled");
  expect(inspect(report.outputs.height, RIM).points.map(p => p[0])).toEqual([200, 101, 200]);
});
