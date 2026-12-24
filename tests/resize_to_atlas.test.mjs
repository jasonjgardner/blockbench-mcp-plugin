import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const script = fileURLToPath(new URL("../skills/blockbench-gpt-image-textures/scripts/resize_to_atlas.mjs", import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), "bb-atlas-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

function fixture(name, width, height, pixel) {
  const path = join(workspace, name + ".png");
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  }
  writeFileSync(path, PNG.sync.write({ width, height, data }));
  return path;
}

function resize(source, width, height, ...flags) {
  const path = source + ".out.png";
  const result = Bun.spawnSync(["node", script, source, path, "--width", String(width), "--height", String(height), ...flags]);
  if (result.exitCode) throw new Error(result.stderr.toString());
  const atlas = PNG.sync.read(readFileSync(path));
  expect([atlas.width, atlas.height]).toEqual([width, height]);
  return [...atlas.data];
}

test("crop precedes centre sampling and preserves RGBA at each selected texel", () => {
  const source = fixture("padded canvas", 6, 5, (x, y) => [x, y, x + y, 125 + x]);
  expect(resize(source, 2, 2, "--crop", "1", "1", "4", "4")).toEqual([
    2, 2, 4, 127, 4, 2, 6, 129,
    2, 4, 6, 127, 4, 4, 8, 129,
  ]);
});

test("box sampling weights colours by alpha and snaps alpha only after averaging", () => {
  const source = fixture("fringe", 4, 2, (x, y) =>
    x < 2 ? (y ? [255, 0, 0, 0] : [0, 0, 255, 255]) : [x * 60, 10, 20, 127]);
  expect(resize(source, 2, 1, "--sample", "average")).toEqual([0, 0, 255, 128, 150, 10, 20, 127]);
  expect(resize(source, 2, 1, "--sample", "average", "--alpha-threshold", "128"))
    .toEqual([0, 0, 255, 255, 150, 10, 20, 0]);
});

test("out-of-bounds crops add transparent padding and fractional boxes share no pixels", () => {
  const source = fixture("strip", 5, 1, x => [x * 20, 0, 0, 255]);
  expect(resize(source, 2, 1, "--crop", "-1", "0", "2", "1")).toEqual([0, 0, 0, 0, 0, 0, 0, 255]);
  expect(resize(source, 2, 1, "--sample", "average")).toEqual([20, 0, 0, 255, 70, 0, 0, 255]);
});

test("rejects malformed options before writing an atlas", () => {
  const source = fixture("invalid", 1, 1, () => [1, 2, 3, 4]);
  expect(() => resize(source, 0, 2)).toThrow("positive integers");
  expect(() => resize(source, 1, 1, "--sample", "bilinear")).toThrow("--sample");
  expect(() => resize(source, 1, 1, "--crop", "0", "1", "2")).toThrow("--crop");
  expect(() => resize(source, 1, 1, "--alpha-threshold", "256")).toThrow("--alpha-threshold");
  expect(existsSync(source + ".out.png")).toBe(false);
});
