/** Run with `bun test <this file>`. */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = mkdtempSync(join(tmpdir(), "blockbench-coplanar-test-"));
const script = fileURLToPath(new URL("./find_coplanar_faces.mjs", import.meta.url));

afterAll(() => {
  const target = resolve(workspace);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("blockbench-coplanar-test-")) {
    throw new Error("Refusing cleanup outside the test's temporary directory");
  }
  rmSync(target, { recursive: true, force: true });
});

const cube = (name, from, to, extra = {}) => ({ type: "cube", uuid: name, name, from, to, origin: [0, 0, 0], ...extra });

/** A 5.0-layout document; `groups` maps a group name to `{origin, rotation, children}`. */
function model(elements, { groups = {}, animations = [], version = "5.0" } = {}) {
  const grouped = new Set(Object.values(groups).flatMap(group => group.children));
  return {
    meta: { format_version: version, model_format: "free" },
    elements,
    groups: Object.entries(groups).map(([name, group]) => ({ uuid: name, name, origin: group.origin ?? [0, 0, 0], rotation: group.rotation ?? [0, 0, 0] })),
    outliner: [
      ...Object.entries(groups).map(([name, group]) => ({ uuid: name, isOpen: true, children: group.children })),
      ...elements.map(element => element.uuid).filter(uuid => !grouped.has(uuid)),
    ],
    animations,
  };
}

/** Writes the document, runs the detector on it and returns the parsed report. */
function detect(name, doc, flags = []) {
  const path = join(workspace, `${name}.bbmodel`);
  writeFileSync(path, JSON.stringify(doc));
  const result = Bun.spawnSync([process.execPath, script, path, ...flags]);
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.toString());
}

const post = cube("post", [0, 0, 0], [2, 16, 2]);

test("a rail run into a post with flush faces is reported", () => {
  const report = detect("flush", model([post, cube("rail", [1, 6, 0], [12, 7, 1])]));
  expect(report.counts.coplanar_pairs).toBe(1);
  const [pair] = report.conflicts;
  expect([pair.a.name, pair.b.name].toSorted()).toEqual(["post", "rail"]);
  expect(pair.faces).toHaveLength(1);
  expect(pair.faces[0]).toMatchObject({ a_face: "north", b_face: "north", kind: "coplanar", facing: "same", plane: "-z @ 0", area: 1 });
  expect(pair.faces[0].region).toEqual({ min: [1, 6, 0], max: [2, 7, 0] });
});

test("a butt joint and a recessed rail are clean", () => {
  expect(detect("butt", model([post, cube("rail", [2, 6, 0], [12, 7, 1])])).conflicts).toEqual([]);
  expect(detect("recessed", model([post, cube("rail", [1, 6, 0.5], [12, 7, 1.5])])).conflicts).toEqual([]);
});

test("a face barely proud of another is reported as near, and --near widens or narrows that", () => {
  const doc = model([post, cube("rail", [1, 6, -0.005], [12, 7, 1])]);
  expect(detect("near", doc).conflicts[0].faces[0]).toMatchObject({ kind: "near", gap: 0.005 });
  expect(detect("near-tight", doc, ["--near", "0.002"]).conflicts).toEqual([]);
});

test("a zero-thickness decal on a surface is reported from both of its sides", () => {
  const table = cube("table", [0, 0, 0], [8, 1, 8]);
  const both = detect("decal", model([table, cube("decal", [2, 1, 2], [6, 1, 6])]));
  expect(both.conflicts[0].faces.map(face => face.facing).toSorted()).toEqual(["back_to_back", "same"]);
  const disabled = { faces: { up: { texture: null }, down: { texture: null } } };
  expect(detect("decal-off", model([table, cube("decal", [2, 1, 2], [6, 1, 6], disabled)])).conflicts).toEqual([]);
});

test("rotated groups keep the conflict, in both file layouts", () => {
  const elements = [post, cube("rail", [1, 6, 0], [12, 7, 1])];
  const groups = { frame: { origin: [3, 0, 3], rotation: [0, 45, 10], children: ["post", "rail"] } };
  const current = detect("rotated", model(elements, { groups }));
  expect(current.counts.coplanar_pairs).toBe(1);
  expect(current.conflicts[0].faces[0].plane).toStartWith("normal ");
  expect(current.conflicts[0].a.group_path).toBe("frame");

  const legacy = { ...model(elements, { version: "4.10" }), groups: undefined, outliner: [{ uuid: "frame", name: "frame", origin: [3, 0, 3], rotation: [0, 45, 10], children: ["post", "rail"] }] };
  expect(detect("legacy", legacy).conflicts[0].faces[0].area).toBe(current.conflicts[0].faces[0].area);
});

test("stacked copies of a cube are marked as duplicates", () => {
  const report = detect("duplicate", model([post, { ...post, uuid: "post_copy", name: "post_copy" }]));
  expect(report.counts.duplicate_pairs).toBe(1);
  expect(report.conflicts[0].faces).toHaveLength(6);
});

test("hidden elements are skipped unless asked for", () => {
  const doc = model([post, cube("rail", [1, 6, 0], [12, 7, 1], { visibility: false })]);
  expect(detect("hidden", doc).counts).toMatchObject({ coplanar_pairs: 0, elements_skipped_hidden: 1 });
  expect(detect("hidden-on", doc, ["--include-hidden"]).counts.coplanar_pairs).toBe(1);
});

test("a closed mesh resting on a cube is clean, an open plane face-down on it is not", () => {
  const table = cube("table", [0, 0, 0], [8, 1, 8]);
  const vertices = { a: [0, 0, 0], b: [1, 0, 0], c: [1, 0, 1], d: [0, 0, 1], e: [0, 1, 0], f: [1, 1, 0], g: [1, 1, 1], h: [0, 1, 1] };
  const quad = keys => ({ vertices: keys.split("") });
  const box = { type: "mesh", uuid: "box", name: "box", origin: [2, 1, 2], rotation: [0, 0, 0], vertices, faces: { bottom: quad("abcd"), top: quad("ehgf"), s1: quad("abfe"), s2: quad("bcgf"), s3: quad("cdhg"), s4: quad("daeh") } };
  expect(detect("mesh-closed", model([table, box])).conflicts).toEqual([]);

  const plane = { ...box, uuid: "plane", name: "plane", faces: { bottom: quad("abcd") } };
  expect(detect("mesh-open", model([table, plane])).conflicts[0].faces[0]).toMatchObject({ facing: "back_to_back", area: 1 });

  const doubled = { ...box, uuid: "doubled", name: "doubled", origin: [20, 5, 20], faces: { one: quad("abcd"), two: quad("abcd") } };
  expect(detect("mesh-doubled", model([doubled])).conflicts[0]).toMatchObject({ same_element: true, kind: "coplanar" });
});

test("--poses reports faces that only meet while animated", () => {
  const key = (time, y) => ({ channel: "position", time, interpolation: "linear", data_points: [{ x: 0, y, z: 0 }] });
  const doc = model([cube("box", [0, 0, 0], [8, 10, 8]), cube("lid", [0, 10, 0], [8, 11, 8])], {
    groups: { lid_bone: { origin: [0, 10, 0], children: ["lid"] } },
    animations: [{ name: "close", length: 1, animators: { lid_bone: { name: "lid_bone", type: "bone", keyframes: [key(0, 0), key(1, -1)] } } }],
  });
  expect(detect("pose-rest", doc).counts).toMatchObject({ coplanar_pairs: 0, pose_only_pairs: 0, poses_checked: false });
  const posed = detect("pose", doc, ["--poses"]);
  expect(posed.conflicts).toEqual([]);
  expect(posed.pose_conflicts).toHaveLength(1);
  expect(posed.pose_conflicts[0]).toMatchObject({ clip: "close", times: [1], kind: "coplanar" });
  expect(posed.pose_conflicts[0].faces.map(face => face.a_face).toSorted()).toEqual(["east", "north", "south", "up", "west"]);
});

test("a slightly tilted decal is reported wherever it sits on the floor", () => {
  const floor = cube("floor", [0, 0, 0], [64, 1, 64]);
  const decal = x => cube("decal", [x, 1, 30], [x + 3, 1, 33], { origin: [x, 1, 30], rotation: [0, 0, 0.15] });
  expect(detect("tilt-inside", model([floor, decal(1)])).conflicts).toHaveLength(1);
  // Overhanging the edge puts the decal first in the sweep; the result must not depend on that.
  expect(detect("tilt-overhang", model([floor, decal(-1)])).conflicts).toHaveLength(1);
});

test("a cube with faces switched off is open, except in front-side-only formats", () => {
  const off = { texture: null };
  const table = cube("table", [0, 0, 0], [8, 1, 8]);
  const sticker = cube("sticker", [2, 1, 2], [6, 2, 6], { faces: { up: off, north: off, south: off, east: off, west: off } });
  expect(detect("one-face", model([table, sticker])).conflicts[0].faces[0]).toMatchObject({ facing: "back_to_back", area: 16 });
  const javaBlock = { ...model([table, sticker]), meta: { format_version: "5.0", model_format: "java_block" } };
  const report = detect("one-face-java", javaBlock);
  expect(report.conflicts).toEqual([]);
  expect(report.settings.back_faces_checked).toBe(false);
});

/** A unit box mesh; `welded: false` gives every face its own vertices, `skip` leaves faces out. */
function meshBox(name, origin, { welded = true, skip = [] } = {}) {
  const corners = { a: [0, 0, 0], b: [1, 0, 0], c: [1, 0, 1], d: [0, 0, 1], e: [0, 1, 0], f: [1, 1, 0], g: [1, 1, 1], h: [0, 1, 1] };
  const loops = { bottom: "abcd", top: "ehgf", s1: "abfe", s2: "bcgf", s3: "cdhg", s4: "daeh" };
  const kept = Object.entries(loops).filter(([face]) => !skip.includes(face));
  const keyOf = (face, corner) => (welded ? corner : `${face}_${corner}`);
  return {
    type: "mesh",
    uuid: name,
    name,
    origin,
    rotation: [0, 0, 0],
    vertices: Object.fromEntries(kept.flatMap(([face, loop]) => loop.split("").map(corner => [keyOf(face, corner), corners[corner]]))),
    faces: Object.fromEntries(kept.map(([face, loop]) => [face, { vertices: loop.split("").map(corner => keyOf(face, corner)) }])),
  };
}

test("mesh closedness is judged by position, and an open mesh is open on every face", () => {
  const table = cube("table", [0, 0, 0], [8, 1, 8]);
  expect(detect("mesh-unwelded", model([table, meshBox("crate", [2, 1, 2], { welded: false })])).conflicts).toEqual([]);
  const tray = detect("mesh-tray", model([table, meshBox("tray", [2, 1, 2], { skip: ["top"] })]));
  expect(tray.conflicts[0].faces[0]).toMatchObject({ a_face: "up", b_face: "bottom", facing: "back_to_back" });
});

test("a rest conflict is not repeated as pose-only when a pose reorders the elements", () => {
  const key = (time, x) => ({ channel: "position", time, interpolation: "linear", data_points: [{ x, y: 0, z: 0 }] });
  const doc = model([cube("wall", [0, 0, 0], [10, 10, 1]), cube("plaque", [1, 1, 0], [3, 3, 0.5])], {
    groups: { slider: { children: ["plaque"] } },
    animations: [{ name: "slide", length: 1, animators: { slider: { name: "slider", type: "bone", keyframes: [key(0, 0), key(1, -1.5)] } } }],
  });
  const report = detect("pose-reorder", doc, ["--poses"]);
  expect(report.counts).toMatchObject({ coplanar_pairs: 1, pose_only_pairs: 0 });
});

test("a step keyframe at a time that is not a short decimal is still posed", () => {
  const key = (time, y) => ({ channel: "position", time, interpolation: "step", data_points: [{ x: 0, y, z: 0 }] });
  const doc = model([cube("box", [0, 0, 0], [8, 10, 8]), cube("lid", [0, 10, 0], [8, 11, 8])], {
    groups: { lid_bone: { origin: [0, 10, 0], children: ["lid"] } },
    animations: [{ name: "snap", length: 2 / 24, animators: { lid_bone: { name: "lid_bone", type: "bone", keyframes: [key(0, 0), key(2 / 24, -1)] } } }],
  });
  expect(detect("pose-step", doc, ["--poses"]).counts.pose_only_pairs).toBe(1);
});

test("faces that only share an edge are never reported, even with --min-area 0", () => {
  const doc = model([cube("left", [0, 0, 0], [4, 4, 4]), cube("right", [4.001, 0, 0], [8, 4, 4])]);
  expect(detect("edge-only", doc, ["--min-area", "0"]).conflicts).toEqual([]);
});

test("hidden groups are skipped and malformed entries do not stop the run", () => {
  const elements = [post, cube("rail", [1, 6, 0], [12, 7, 1])];
  const hidden = model(elements, { groups: { rails: { children: ["rail"] } } });
  const withHiddenGroup = { ...hidden, groups: hidden.groups.map(group => ({ ...group, visibility: false })) };
  expect(detect("hidden-group", withHiddenGroup).counts).toMatchObject({ coplanar_pairs: 0, elements_skipped_hidden: 1 });

  const broken = model([...elements, { ...meshBox("odd", [20, 0, 20]), faces: { gone: null } }], {
    groups: { frame: { children: ["post"] } },
    animations: [{ name: "odd", length: 1, animators: { frame: { type: "bone", keyframes: [{ channel: "rotation", data_points: [{ x: 0, y: 0, z: 0 }] }] }, lost: null } }],
  });
  expect(detect("malformed", broken, ["--poses"]).counts.coplanar_pairs).toBe(1);
});

test("repeated findings are summarized as one pattern", () => {
  const rails = [6, 10].map(y => cube(`rail_${y}`, [1, y, 0], [12, y + 1, 1]));
  const [pattern] = detect("patterns", model([post, ...rails])).patterns;
  expect(pattern).toMatchObject({ parts: "post ~ rail_#", kind: "coplanar", pairs: 2, area: 2, planes: ["-z @ 0"] });
});

test("a missing file fails with exit code 1", () => {
  const result = Bun.spawnSync([process.execPath, script, join(workspace, "missing.bbmodel")]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("find_coplanar_faces:");
});
