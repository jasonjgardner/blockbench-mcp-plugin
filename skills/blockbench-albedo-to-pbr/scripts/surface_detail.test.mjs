/** Run with `bun test <this file>`; Python 3.10+ with numpy and Pillow must be available. */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = mkdtempSync(join(tmpdir(), "blockbench-surface-detail-test-"));
const script = fileURLToPath(new URL("./surface_detail.py", import.meta.url));
const python = process.env.PYTHON ?? "python";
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

/** Execute Python without shell interpolation. */
function runPython(args, input = "") {
  return Bun.spawnSync([python, ...args], { stdin: Buffer.from(input), env: process.env });
}

/** Run the script and parse its JSON report; throws with stderr on failure. */
function run(...args) {
  const result = runPython([script, ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

/** Evaluate a numpy/Pillow snippet that prints JSON; `spec` arrives on stdin. */
function evaluate(code, spec = {}) {
  const result = runPython(["-c", `import json, sys\nimport numpy as np\nfrom PIL import Image\nspec = json.load(sys.stdin)\n${code}`], JSON.stringify(spec));
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  const text = result.stdout.toString().trim();
  return text ? JSON.parse(text) : undefined;
}

/** Channel values at [x, y] points, plus per-channel mean and standard deviation. */
function inspect(path, points = []) {
  return evaluate(`
a = np.asarray(Image.open(spec["path"]).convert("RGBA")).astype(float)
print(json.dumps({
  "points": [a[y, x].tolist() for x, y in spec["points"]],
  "mean": a.reshape(-1, 4).mean(0).tolist(),
  "std": a.reshape(-1, 4).std(0).tolist(),
}))`, { path, points });
}

/**
 * Write the shared fixtures: a plateau height, its DirectX and OpenGL normals,
 * an albedo whose left four columns are transparent, and a uniform MER.
 */
function fixtures() {
  const paths = Object.fromEntries(["height", "normal_dx", "normal_gl", "albedo", "mer"].map(key => [key, join(workspace, `${key}.png`)]));
  evaluate(`
n, (a, b) = spec["size"], spec["plateau"]
h = np.full((n, n), 50.0)
h[a:b, a:b] = 200.0
Image.fromarray(h.astype(np.uint8)).save(spec["paths"]["height"])
p = np.pad(h / 255, 1, mode="edge")
dx = p[1:-1, 2:] - p[1:-1, :-2]
up = p[:-2, 1:-1] - p[2:, 1:-1]
for key, sign in (("normal_dx", 1.0), ("normal_gl", -1.0)):
    v = np.stack([-dx, sign * up, np.ones_like(dx)], -1)
    v /= np.linalg.norm(v, axis=-1, keepdims=True)
    Image.fromarray(np.rint((v * 0.5 + 0.5) * 255).astype(np.uint8)).save(spec["paths"][key])
albedo = np.full((n, n, 4), 120, np.uint8)
albedo[..., 3] = 255
albedo[:, :4, 3] = 0
Image.fromarray(albedo).save(spec["paths"]["albedo"])
mer = np.zeros((n, n, 3), np.uint8)
mer[..., 2] = 128
Image.fromarray(mer).save(spec["paths"]["mer"])
`, { size: SIZE, plateau: PLATEAU, paths });
  return paths;
}

const maps = fixtures();
/** Just inside the plateau's left edge, just outside it, and its flat centre. */
const RIM = [[8, 16], [7, 16], [16, 16]];

test("noise is deterministic per seed and tiles across both borders", () => {
  const out = seed => join(workspace, `fbm_${seed}.png`);
  run("noise", "--size", "64x64", "--cells", "4", "--seed", "3", "--out", out(3));
  run("noise", "--size", "64x64", "--cells", "4", "--seed", "4", "--out", out(4));
  const repeat = join(workspace, "fbm_3_again.png");
  run("noise", "--size", "64x64", "--cells", "4", "--seed", "3", "--out", repeat);
  const seams = evaluate(`
a = np.asarray(Image.open(spec["a"]).convert("L")).astype(float)
b = np.asarray(Image.open(spec["b"]).convert("L")).astype(float)
c = np.asarray(Image.open(spec["c"]).convert("L")).astype(float)
print(json.dumps({
  "seam_x": float(np.abs(a[:, 0] - a[:, -1]).mean()),
  "seam_y": float(np.abs(a[0] - a[-1]).mean()),
  "interior": float(np.abs(np.diff(a, axis=1)).mean()),
  "same": bool((a == c).all()),
  "differs": bool((a != b).any()),
  "range": [float(a.min()), float(a.max())],
}))`, { a: out(3), b: out(4), c: repeat });
  expect(seams.same).toBe(true);
  expect(seams.differs).toBe(true);
  expect(seams.range).toEqual([0, 255]);
  expect(seams.seam_x).toBeLessThan(seams.interior * 2);
  expect(seams.seam_y).toBeLessThan(seams.interior * 2);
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
  ].map(args => runPython([script, ...args, "--out", workspace, "--name", "albedo"]));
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
  ].map(args => runPython([script, ...args]));
  expect(attempts.map(result => result.exitCode === 0)).toEqual(attempts.map(() => false));
  expect([curvature, noise, maps.height].map(path => inspect(path).mean)).toEqual(before);
  expect(Bun.file(join(workspace, "albedo_edge_mask.png")).size).toBe(0);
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

  const missing = runPython([script, "wear", "--curvature", join(workspace, "absent.png"), "--mer", maps.mer, "--edge-roughness", "0.2"]);
  expect(missing.exitCode).not.toBe(0);
  expect(missing.stderr.toString()).toContain("file not found");
  expect(missing.stderr.toString()).not.toContain("Traceback");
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
  const mask = join(workspace, "half_mask.png");
  evaluate(`
m = np.zeros((32, 32), np.uint8)
m[:, 16:] = 255
Image.fromarray(m).save(spec["mask"])`, { mask });
  const report = run("detail", "--noise", noise, "--mer", maps.mer, "--mask", mask, "--roughness-amount", "0.2",
    "--out", join(workspace, "masked"), "--name", "masked");
  const halves = evaluate(`
b = np.asarray(Image.open(spec["path"]).convert("RGB")).astype(float)[..., 2]
print(json.dumps({"inside": float(b[:, 16:].mean()), "inside_std": float(b[:, 16:].std()), "outside": [float(b[:, :16].min()), float(b[:, :16].max())]}))`,
    { path: report.outputs.mer });
  expect(Math.abs(halves.inside - 128)).toBeLessThan(1);
  expect(halves.inside_std).toBeGreaterThan(3);
  expect(halves.outside).toEqual([128, 128]);
});

test("face rectangles reject input without a region list and ignore sides clipped by the image", () => {
  const raw = join(workspace, "raw_inspection.json");
  writeFileSync(raw, JSON.stringify({ cubes: [] }));
  const rejected = runPython([script, "curvature", "--face-rects", raw, "--size", "32x32", "--out", join(workspace, "raw.png")]);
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
  const heightChange = evaluate(`
before = np.asarray(Image.open(spec["before"]).convert("L")).astype(float)
after = np.asarray(Image.open(spec["after"]).convert("L")).astype(float)
print(json.dumps({"island": float(np.abs(after - before)[:, 4:].mean()), "gutter": float(np.abs(after - before)[:, :4].max())}))`,
    { before: maps.height, after: report.outputs.height });
  expect(heightChange.island).toBeGreaterThan(2);
  expect(heightChange.gutter).toBe(0);
});
