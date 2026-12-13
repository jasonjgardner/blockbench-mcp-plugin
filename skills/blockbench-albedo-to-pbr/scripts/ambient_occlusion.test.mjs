/** Run with `bun test <this file>`; Python 3.10+ with numpy and Pillow must be available. */
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = mkdtempSync(join(tmpdir(), "blockbench-ambient-occlusion-test-"));
const script = fileURLToPath(new URL("./ambient_occlusion.py", import.meta.url));
const python = process.env.PYTHON ?? "python";
/** Each check spawns Python; a cold interpreter with numpy takes a few hundred milliseconds. */
setDefaultTimeout(60_000);

afterAll(() => {
  const target = resolve(workspace);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("blockbench-ambient-occlusion-test-")) {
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

/** RGBA values at [x, y] points. */
function pixels(path, points) {
  return evaluate(`
a = np.asarray(Image.open(spec["path"]).convert("RGBA"))
print(json.dumps([a[y, x].tolist() for x, y in spec["points"]]))`, { path, points });
}

/** Gray level at [x, y] points. */
const grays = (path, points) => pixels(path, points).map(pixel => pixel[0]);

/** Write a solid-colour PNG, optionally with a transparent band over the first columns. */
function solid(name, size, colour, transparentColumns = 0) {
  const path = join(workspace, name);
  evaluate(`
a = np.zeros((spec["size"], spec["size"], len(spec["colour"])), np.uint8)
a[...] = spec["colour"]
if spec["gutter"]:
    a[:, :spec["gutter"], 3] = 0
Image.fromarray(a[..., 0] if a.shape[2] == 1 else a).save(spec["path"])`, { path, size, colour, gutter: transparentColumns });
  return path;
}

const OFF = { uv: [0, 0, 0, 0], texture: null };
const noFaces = { north: OFF, east: OFF, south: OFF, west: OFF, up: OFF, down: OFF };
const texture = { name: "atlas", uuid: "tex-0", width: 32, height: 32, uv_width: 32, uv_height: 32 };

/** A 16x1x16 floor whose top face fills the texels 0..16, plus optional extra nodes. */
function model(name, { up = { uv: [0, 0, 16, 16], texture: 0 }, floorOverride = {}, elements = [], groups = [], outliner, format, textureOverride = {} } = {}) {
  const floor = { uuid: "floor", name: "floor", type: "cube", from: [0, 0, 0], to: [16, 1, 16], origin: [0, 0, 0], faces: { ...noFaces, up }, ...floorOverride };
  const all = [floor, ...elements];
  const doc = {
    meta: { format_version: "5.0", ...(format ? { model_format: format } : {}) }, resolution: { width: 32, height: 32 }, elements: all, groups,
    outliner: outliner ?? all.map(element => element.uuid), textures: [{ ...texture, ...textureOverride }],
  };
  const path = join(workspace, `${name}.bbmodel`);
  writeFileSync(path, JSON.stringify(doc));
  return path;
}

/** A wall standing on the floor's +X edge: x 12..16, full depth, 8 tall. */
const wall = { uuid: "wall", name: "wall", type: "cube", from: [12, 1, 0], to: [16, 9, 16], origin: [0, 0, 0], faces: noFaces };

/** Bake the model at one sample per texel and return gray levels at the points. */
function bake(file, points, ...extra) {
  const out = file.replace(".bbmodel", "_ao.png");
  const report = run("bake", file, "--out", out, "--step", "1", "--rays", "64", "--blur", "0", ...extra);
  return { report, levels: grays(out, points), out };
}

test("height AO darkens the foot of a plateau and leaves open and raised texels white", () => {
  const height = join(workspace, "plateau.png");
  evaluate(`
h = np.full((32, 32), 50, np.uint8)
h[8:24, 8:24] = 200
Image.fromarray(h).save(spec["path"])`, { path: height });
  const out = join(workspace, "plateau_ao.png");
  const report = run("height", "--height", height, "--out", out);
  const [foot, far, top, rim] = grays(out, [[7, 16], [0, 0], [16, 16], [8, 16]]);
  expect(foot).toBeLessThan(230);
  expect([far, top, rim]).toEqual([255, 255, 255]);
  expect(report.occludedPct).toBeGreaterThan(0);

  const deeper = join(workspace, "plateau_ao_deep.png");
  run("height", "--height", height, "--out", deeper, "--depth", "16");
  expect(grays(deeper, [[7, 16]])[0]).toBeLessThan(foot);
});

test("height AO ignores texels outside the UV islands", () => {
  const height = join(workspace, "ramp.png");
  evaluate(`
h = np.full((32, 32), 40, np.uint8)
h[:, :4] = 255
Image.fromarray(h).save(spec["path"])`, { path: height });
  const albedo = solid("gutter_albedo.png", 32, [120, 120, 120, 255], 4);
  const plain = join(workspace, "ramp_plain.png");
  const masked = join(workspace, "ramp_masked.png");
  run("height", "--height", height, "--out", plain);
  run("height", "--height", height, "--albedo", albedo, "--out", masked);
  expect(grays(plain, [[4, 16]])[0]).toBeLessThan(255);
  expect(grays(masked, [[4, 16], [1, 16]])).toEqual([255, 255]);
});

test("bake shades the floor toward a wall and marks the covered strip as buried", () => {
  const { report, levels } = bake(model("wall", { elements: [wall] }), [[1, 8], [11, 8], [14, 8], [28, 28]]);
  const [open, nearWall, covered, unused] = levels;
  expect(open).toBeGreaterThan(215);
  expect(nearWall).toBeLessThan(open - 40);
  expect(covered).toBe(0);
  expect(unused).toBe(255);
  expect(report.cubes).toBe(2);
  expect(report.buriedPct).toBeGreaterThan(0.2);
});

test("bake follows flipped and rotated face UVs", () => {
  const flipped = bake(model("flipped", { up: { uv: [16, 0, 0, 16], texture: 0 }, elements: [wall] }), [[1, 8], [14, 8]]).levels;
  expect(flipped[0]).toBe(0);
  expect(flipped[1]).toBeGreaterThan(215);

  const rotated = bake(model("rotated", { up: { uv: [0, 0, 16, 16], rotation: 90, texture: 0 }, elements: [wall] }), [[8, 1], [8, 14]]).levels;
  expect(rotated[0]).toBe(0);
  expect(rotated[1]).toBeGreaterThan(215);
});

test("bake applies group rotation from groups[] and from legacy inline outliner groups", () => {
  const group = { uuid: "g1", name: "turned", origin: [8, 0, 8], rotation: [0, 90, 0] };
  const current = model("grouped", { elements: [wall], groups: [group], outliner: ["floor", { uuid: "g1", children: ["wall"] }] });
  const legacy = model("legacy", { elements: [wall], outliner: ["floor", { ...group, children: ["wall"] }] });
  const points = [[8, 1], [8, 14], [14, 8]];
  const [covered, open, side] = bake(current, points).levels;
  expect(covered).toBe(0);
  expect(open).toBeGreaterThan(215);
  expect(side).toBeGreaterThan(0);
  expect(bake(legacy, points).levels).toEqual([covered, open, side]);
});

test("bake skips hidden and excluded elements and can add a ground", () => {
  const hidden = bake(model("hidden", { elements: [{ ...wall, visibility: false }] }), [[11, 8], [14, 8]]).levels;
  expect(hidden).toEqual([255, 255]);
  const excluded = bake(model("excluded", { elements: [wall] }), [[11, 8], [14, 8]], "--exclude", "wall").levels;
  expect(excluded).toEqual([255, 255]);

  const leg = { uuid: "leg", name: "leg", type: "cube", from: [7, 0, 7], to: [9, 4, 9], origin: [0, 0, 0], faces: noFaces };
  const table = { from: [0, 4, 0], to: [16, 5, 16], faces: { ...noFaces, down: { uv: [0, 0, 16, 16], texture: 0 } } };
  const lifted = model("lifted", { floorOverride: table, elements: [leg] });
  const reach = ["--distance", "16", "--falloff", "0"];
  const free = bake(lifted, [[2, 2]], ...reach).levels[0];
  const grounded = bake(lifted, [[2, 2]], ...reach, "--ground").levels[0];
  expect(free).toBeGreaterThan(215);
  expect(grounded).toBeLessThan(free - 40);
});

test("bake receives on mesh faces and is occluded by mesh faces", () => {
  const floorMesh = {
    uuid: "mesh-floor", name: "mesh-floor", type: "mesh", origin: [0, 1, 0],
    vertices: { a: [0, 0, 0], b: [16, 0, 0], c: [16, 0, 16], d: [0, 0, 16] },
    faces: { f: { vertices: ["a", "c", "d", "b"], uv: { a: [16, 0], b: [32, 0], c: [32, 16], d: [16, 16] }, texture: 0 } },
  };
  const fence = {
    uuid: "fence", name: "fence", type: "mesh", origin: [12, 1, 0],
    vertices: { a: [0, 0, 0], b: [0, 8, 0], c: [0, 8, 16], d: [0, 0, 16] },
    faces: { f: { vertices: ["a", "b", "c", "d"], uv: {}, texture: null } },
  };
  const file = model("meshes", { up: OFF, elements: [floorMesh, fence] });
  const { report, levels } = bake(file, [[17, 8], [27, 8], [8, 8]]);
  const [open, nearFence, unusedCubeFace] = levels;
  expect(report.meshTriangles).toBe(4);
  expect(open).toBeGreaterThan(215);
  expect(nearFence).toBeLessThan(open - 40);
  expect(unusedCubeFace).toBe(255);
});

test("bake covers faces thinner than a texel and includes elements the outliner does not list", () => {
  const sliver = bake(model("sliver", { up: { uv: [0, 4.2, 16, 4.6], texture: 0 } }), [[8, 4]]);
  expect(sliver.report.bakedTexels).toBe(16);
  expect(sliver.levels[0]).toBeGreaterThan(215);

  const unlisted = bake(model("unlisted", { elements: [wall], outliner: ["floor"] }), [[1, 8], [14, 8]]).levels;
  expect(unlisted[0]).toBeGreaterThan(215);
  expect(unlisted[1]).toBe(0);
});

test("bake mirrors a cube whose from exceeds its to, as Blockbench does", () => {
  const [nearOrigin, farSide] = bake(model("negative", { floorOverride: { from: [16, 0, 0], to: [0, 1, 16] }, elements: [wall] }), [[1, 8], [14, 8]]).levels;
  expect(nearOrigin).toBe(0);
  expect(farSide).toBeGreaterThan(215);
});

test("bake measures UVs against the project resolution unless the format has per-texture UV sizes", () => {
  const stale = { uv_width: 16, uv_height: 16 };
  const points = [[1, 8], [14, 8], [28, 28]];
  const bedrock = bake(model("stale_uv", { format: "bedrock", textureOverride: stale, elements: [wall] }), points).levels;
  expect(bedrock[0]).toBeGreaterThan(215);
  expect([bedrock[1], bedrock[2]]).toEqual([0, 255]);

  const free = bake(model("own_uv", { format: "free", textureOverride: stale, up: { uv: [0, 0, 8, 8], texture: 0 }, elements: [wall] }), points).levels;
  expect(free[0]).toBeGreaterThan(215);
  expect([free[1], free[2]]).toEqual([0, 255]);
});

test("bake writes one frame for a flipbook texture and rejects impossible settings", () => {
  const file = model("flipbook", { format: "bedrock", textureOverride: { height: 128 }, elements: [wall] });
  const { report, levels } = bake(file, [[14, 8]]);
  expect(report.frames).toBe(4);
  expect(report.size).toEqual([32, 32]);
  expect(levels[0]).toBe(0);

  const refused = runPython([script, "bake", file, "--out", join(workspace, "never.png"), "--rays", "0"]);
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr.toString()).not.toContain("Traceback");
});

test("bake upsamples a coarser grid to the texture size", () => {
  const file = model("stepped", { elements: [wall] });
  const out = join(workspace, "stepped_ao.png");
  const report = run("bake", file, "--out", out, "--step", "2", "--rays", "32");
  expect(report.size).toEqual([32, 32]);
  expect(report.bakedTexels).toBe(64);
  const [open, covered] = grays(out, [[1, 8], [14, 8]]);
  expect(open).toBeGreaterThan(200);
  expect(covered).toBeLessThan(30);
});

test("apply multiplies maps, honours the floor and edits only island texels", () => {
  const first = solid("first_ao.png", 32, [128]);
  const second = solid("second_ao.png", 16, [128]);
  const albedo = solid("apply_albedo.png", 32, [200, 200, 200, 255], 4);
  const mer = solid("apply_mer.png", 32, [0, 0, 128]);
  const normal = solid("apply_normal.png", 32, [128, 128, 255]);
  const report = run("apply", "--ao", first, "--ao", second, "--albedo", albedo, "--mer", mer, "--normal", normal,
    "--floor", "0.4", "--albedo-strength", "1", "--roughness-amount", "0.4", "--orm", "--out", join(workspace, "applied"), "--name", "part");
  expect(Object.keys(report.outputs).sort()).toEqual(["albedo", "ao", "labpbr", "mask", "mer", "orm"]);
  expect(grays(report.outputs.ao, [[16, 16], [1, 16]])).toEqual([102, 255]);
  expect(grays(report.outputs.mask, [[16, 16], [1, 16]])).toEqual([255, 0]);
  expect(pixels(report.outputs.albedo, [[16, 16], [1, 16]])).toEqual([[80, 80, 80, 255], [200, 200, 200, 0]]);
  expect(pixels(report.outputs.mer, [[16, 16]])[0].slice(0, 3)).toEqual([0, 0, 189]);
  expect(pixels(report.outputs.orm, [[16, 16]])[0].slice(0, 3)).toEqual([102, 189, 0]);
  expect(pixels(report.outputs.labpbr, [[16, 16]])[0].slice(0, 3)).toEqual([128, 128, 102]);
});

test("apply with only AO maps writes the combined map, and no command overwrites an input", () => {
  const ao = solid("solo_ao.png", 32, [64]);
  const report = run("apply", "--ao", ao, "--out", join(workspace, "solo"));
  expect(Object.keys(report.outputs).sort()).toEqual(["ao", "mask"]);
  expect(grays(report.outputs.ao, [[3, 3]])).toEqual([64]);

  const file = model("guard", { elements: [wall] });
  const attempts = [
    ["apply", "--ao", ao, "--out", workspace, "--name", "solo"],
    ["height", "--height", ao, "--out", ao],
    ["bake", file, "--out", file],
  ].map(args => runPython([script, ...args]));
  expect(attempts.map(result => result.exitCode === 0)).toEqual([false, false, false]);
  expect(attempts.every(result => result.stderr.toString().includes("overwrite an input"))).toBe(true);
  expect(grays(ao, [[3, 3]])).toEqual([64]);

  const empty = solid("empty_albedo.png", 32, [200, 200, 200, 0]);
  const nothing = runPython([script, "apply", "--ao", ao, "--albedo", empty, "--albedo-strength", "0.5", "--out", join(workspace, "empty"), "--name", "empty"]);
  expect(nothing.exitCode).not.toBe(0);
  expect(nothing.stderr.toString()).not.toContain("Traceback");
  expect(Bun.file(join(workspace, "empty", "empty_ao.png")).size).toBe(0);
});
