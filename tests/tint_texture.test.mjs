import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const script = fileURLToPath(new URL("../skills/blockbench-vanilla-textures/scripts/tint_texture.mjs", import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), "blockbench-vanilla-tint-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

function fixture(name, width, pixels) {
  const file = join(workspace, name);
  writeFileSync(file, PNG.sync.write({ width, height: pixels.length / width, data: Buffer.from(pixels.flat()) }));
  return file;
}

function run(input, name, ...options) {
  const output = join(workspace, name);
  const result = Bun.spawnSync(["node", script, input, output, ...options]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  const { data, width, height } = PNG.sync.read(readFileSync(output));
  return { data: [...data], width, height, report: result.stdout.toString().trim() };
}

test("tints each frame before tiling and preserves the input's alpha", () => {
  const input = fixture("strip.png", 1, [[201, 128, 77, 0], [255, 255, 255, 173]]);
  const result = run(input, "tinted.png", "--color", "#8040FF", "--tile", "2x3");
  const expected = [100, 32, 77, 0, 100, 32, 77, 0, 128, 64, 255, 173, 128, 64, 255, 173];
  expect(result.width).toBe(2);
  expect(result.height).toBe(6);
  expect(result.data).toEqual([...expected, ...expected, ...expected]);
  expect(result.report).toEndWith("tinted.png 2x6 tint #8040ff");
});

test("overlay uses alpha as a mask and produces opaque output, including the untinted dirt", () => {
  const input = fixture("side.png", 3, [0, 128, 255].map(a => [201, 128, 77, a]));
  const result = run(input, "overlay.png", "--overlay", "--color", "804000");
  expect(result.data).toEqual([201, 128, 77, 255, 150, 80, 38, 255, 100, 32, 0, 255]);
});

test("biome lookup multiplies downfall by temperature and clamps both parameters", () => {
  const input = fixture("white.png", 1, [[255, 255, 255, 255]]);
  const map = fixture("biome.png", 3, Array.from({ length: 9 }, (_, i) => [i, 60, 42, 255]));
  const sample = (...args) => run(input, "grass.png", "--colormap", map, ...args).data;
  expect(sample()).toEqual([3, 60, 42, 255]);
  expect(sample("--temperature", "0.5", "--downfall", "1")).toEqual([4, 60, 42, 255]);
  expect(sample("--temperature", "2", "--downfall", "-1")).toEqual([6, 60, 42, 255]);
  expect(sample("--temperature", "0.75", "--downfall", "1")).toEqual([0, 60, 42, 255]);
});

test("rejects malformed options without creating a file", () => {
  const input = fixture("plain.png", 1, [[21, 46, 88, 204]]);
  expect(run(input, "tiles.png", "--tile", "2x1").data).toEqual([21, 46, 88, 204, 21, 46, 88, 204]);
  expect(() => run(input, "invalid.png", "--overlay")).toThrow("--overlay needs");
  expect(() => run(input, "invalid.png", "--color", "#1abc0z")).toThrow("expected #RRGGBB");
  expect(() => run(input, "invalid.png", "--tile", "2x0")).toThrow("--tile expects");
  expect(existsSync(join(workspace, "invalid.png"))).toBe(false);
});
