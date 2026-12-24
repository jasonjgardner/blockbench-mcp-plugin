import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { locate } from "../skills/blockbench-substance/scripts/sat_locate.mjs";
import { extractReport, log2Size, parseInfo } from "../skills/blockbench-substance/scripts/sat_render.mjs";
import { substitute } from "../skills/blockbench-substance/scripts/painter_remote.mjs";

const scripts = new URL("../skills/blockbench-substance/scripts/", import.meta.url);

function temporaryFolder(t) {
  const root = mkdtempSync(join(tmpdir(), "substance-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function executable(root, name) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "", { mode: 0o755 });
  return path;
}

test("Painter and SAT prefer PATH over install roots", t => {
  const root = temporaryFolder(t);
  const path = join(root, "path");
  const install = join(root, "install");
  for (const [tool, filename] of [["sbsrender", "sbsrender"], ["painter", "substance3dpainter"]]) {
    executable(install, filename);
    const preferred = executable(path, filename);
    assert.equal(locate(tool, [install], "linux", [path]), preferred);
  }
});

test("Painter uses platform-specific install paths and the macOS executable name on PATH", t => {
  const root = temporaryFolder(t);
  for (const [platform, name] of [
    ["win32", "Adobe Substance 3D Painter.exe"],
    ["linux", "Adobe Substance 3D Painter"],
    ["darwin", "Adobe Substance 3D Painter.app/Contents/MacOS/Adobe Substance 3D Painter"],
  ]) {
    const path = executable(root, name);
    assert.equal(locate("painter", [root], platform, []), path);
  }
  assert.equal(locate("painter", [], "darwin", [root]), join(root, "Adobe Substance 3D Painter"));
});

test("SAT handles rectangular output sizes, multiple graphs and noisy GPU logs", () => {
  assert.equal(log2Size("512"), "9,9");
  assert.equal(log2Size("16x32"), "4,5");
  for (const size of ["0", "3", "2x3", "2x4x8"]) assert.throws(() => log2Size(size));
  const graphs = parseInfo("GRAPH-URL pkg://a\n  INPUT $normalformat INTEGER1\nGRAPH-URL pkg://b\n  OUTPUT C baseColor diffuse\n");
  assert.equal(graphs[0].inputs.$normalformat, "INTEGER1");
  assert.deepEqual(graphs[1].outputs.C, ["baseColor", "diffuse"]);
  assert.deepEqual(extractReport('[info] GPU\n[\n  {"outputs": []}\n]\n[info] done'), [{ outputs: [] }]);
});

test("Painter parameters preserve paths and quotes without changing script structure", () => {
  const value = 'C:\\dir\\a=b "abc"\n{{B}}.obj';
  assert.equal(JSON.parse(substitute('"{{MESH}}"', ["MESH=" + value])), value);
  assert.throws(() => substitute('"{{MESH}}"', []), /Missing --set/);
});

test("Node sends the bundled Painter template and detects host-side errors even on HTTP 200", () => {
  const runner = new URL("painter_remote.mjs", scripts);
  const script = fileURLToPath(new URL("painter_new_project.py", scripts));
  const mock = `
    import { writeFileSync } from "node:fs";
    globalThis.fetch = async (url, options) => {
      const source = Buffer.from(JSON.parse(options.body).python, "base64").toString();
      if (!source.includes('mesh = "C:/model.obj"')) throw new Error("Bad template");
      const path = /with open\\("([^"]+)"/.exec(source)[1];
      writeFileSync(path, JSON.stringify({ ok: false, error: "unsaved" }));
      return new Response("null");
    };
    await import(${JSON.stringify(runner.href)});
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", mock, fileURLToPath(runner), "--python-file", script,
    "--result", "--set", "MESH=C:/model.obj", "--set", "NORMAL=DirectX", "--set", "RESOLUTION=1024", "--set", "BAKE=0",
  ], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 200);
  assert.equal(report.ok, false);
  assert.equal(report.result?.error, "unsaved", result.stdout);
});

function prep(...args) {
  const script = fileURLToPath(new URL("prep_maps.mjs", scripts));
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).written[0];
}

test("palette conversion preserves colors, transparency and hidden RGB during inversion", t => {
  const root = temporaryFolder(t);
  const src = join(root, "palette.png");
  // Two indexed pixels (red and green). Only the second PNG sets green transparent via tRNS.
  const opaque = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAMAAADD/I+4AAAABlBMVEX/AAAA/wDSh+9xAAAAC0lEQVR4nGNgYAQAAAQAAr96P0oAAAAASUVORK5CYII=";
  const transparent = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAMAAADD/I+4AAAABlBMVEX/AAAA/wDSh+9xAAAAAnRSTlP/AOW3MEoAAAALSURBVHicY2BgBAAABAACv3o/SgAAAABJRU5ErkJggg==";
  function convert(input, ...flags) {
    writeFileSync(src, Buffer.from(input, "base64"));
    const output = prep("convert", src, "--out", root, "--suffix", "_out", ...flags);
    return PNG.sync.read(readFileSync(output.file));
  }
  const rgb = convert(opaque);
  assert.equal(rgb.colorType, 2);
  assert.deepEqual([...rgb.data], [255, 0, 0, 255, 0, 255, 0, 255]);
  const rgba = convert(transparent);
  assert.equal(rgba.colorType, 6);
  assert.deepEqual([...rgba.data], [255, 0, 0, 255, 0, 255, 0, 0]);
  assert.deepEqual([...convert(transparent, "--invert").data], [0, 255, 255, 255, 0, 255, 0, 0]);
});

test("map preparation scales 16-bit samples, downsizes and flips only normal green", t => {
  const root = temporaryFolder(t);
  const src = join(root, "map.png");
  const data = new Uint16Array([0, 0, 0, 65535, 65535, 32768, 0, 65535]);
  writeFileSync(src, PNG.sync.write({ width: 2, height: 1, data }, { bitDepth: 16 }));
  const output = prep("convert", src, "--out", root, "--suffix", "_normal", "--size", "1", "--flip-green");
  assert.deepEqual(output.size, [1, 1]);
  assert.deepEqual([...PNG.sync.read(readFileSync(output.file)).data], [128, 191, 0, 255]);
});

test("MER packs luminance, constants and inverted glossiness, then checks layer files", t => {
  const root = temporaryFolder(t);
  const source = join(root, "base.png");
  const mer = join(root, "model_mer.png");
  writeFileSync(source, PNG.sync.write({ width: 1, height: 1, data: Buffer.from([255, 0, 0, 128]) }));
  prep("pack-mer", "--metallic", source, "--emissive", "42", "--glossiness", "50", "--out", mer);
  assert.deepEqual([...PNG.sync.read(readFileSync(mer)).data], [54, 42, 205, 255]);
  const out = join(root, "model.texture_set.json");
  const result = prep("texture-set", "--color", "base", "--mer", "model_mer", "--height", "missing", "--out", out);
  assert.deepEqual(result.missing_layer_files, ["missing"]);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8"))["minecraft:texture_set"],
    { color: "base", metalness_emissive_roughness: "model_mer", heightmap: "missing" });
});
