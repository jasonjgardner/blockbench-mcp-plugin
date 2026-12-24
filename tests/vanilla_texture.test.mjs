import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptUrl = new URL("../skills/blockbench-vanilla-textures/scripts/vanilla_texture.mjs", import.meta.url);
const script = fileURLToPath(scriptUrl);
const runner = `
  const png = Buffer.alloc(24);
  png.writeUInt32BE(16, 16);
  png.writeUInt32BE(16, 20);
  globalThis.fetch = async (url) => {
    if (url.endsWith("/blocks.json")) return new Response("{}");
    if (url.endsWith("/terrain_texture.json") || url.endsWith("/item_texture.json")) return new Response('{"texture_data":{}}');
    if (url.endsWith("/flipbook_textures.json")) return new Response("[]");
    if (url.endsWith(".texture_set.json")) return new Response('{"minecraft:texture_set":{"normal":"../../outside"}}');
    return new Response(png);
  };
  process.argv = [process.execPath, ${JSON.stringify(script)}, ...JSON.parse(process.env.TEST_ARGS)];
  await import(${JSON.stringify(scriptUrl.href)});
`;

function run(args) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", runner], {
    encoding: "utf8",
    env: { ...process.env, TEST_ARGS: JSON.stringify(args) },
  });
}

test("downloads valid paths and rejects traversal and encoded paths", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vanilla-texture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  assert.equal(run(["fetch", "blocks/stone", "--out", out]).status, 0);
  assert.ok(fs.existsSync(path.join(out, "blocks", "stone.png")));
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "vanilla_manifest.json"), "utf8"));
  assert.equal(manifest.textures[0].texture, "blocks/stone");
  for (const spec of ["../../outside", "/absolute", "blocks/../outside", "blocks/%2e%2e/outside", "blocks\\..\\outside", "C:\\outside"]) {
    const result = run(["fetch", spec, "--out", out]);
    assert.notEqual(result.status, 0, spec);
    assert.match(result.stderr, /Invalid texture path/);
  }
  assert.equal(fs.existsSync(path.join(root, "outside.png")), false);
});

test("rejects manifest symlinks without overwriting their targets", { skip: process.platform === "win32" }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vanilla-texture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  const target = path.join(root, "outside.json");
  const manifest = path.join(out, "vanilla_manifest.json");
  fs.mkdirSync(out);
  fs.writeFileSync(target, "untouched");
  fs.symlinkSync(target, manifest);
  const result = run(["fetch", "blocks/stone", "--out", out]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Texture path is a symlink/);
  assert.equal(fs.readFileSync(target, "utf8"), "untouched");
  fs.unlinkSync(target);
  assert.notEqual(run(["fetch", "blocks/stone", "--out", out]).status, 0);
  assert.equal(fs.existsSync(target), false);
});

test("rejects escaping texture set layers and output symlinks", { skip: process.platform === "win32" }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vanilla-texture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  const outside = path.join(root, "outside");
  fs.mkdirSync(out);
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(out, "linked"));
  assert.notEqual(run(["fetch", "linked/new/stone", "--out", out]).status, 0);
  assert.equal(fs.existsSync(path.join(outside, "new")), false);
  fs.symlinkSync(path.join(outside, "stone.png"), path.join(out, "stone.png"));
  assert.notEqual(run(["fetch", "stone", "--out", out]).status, 0);
  assert.equal(fs.existsSync(path.join(outside, "stone.png")), false);
  assert.notEqual(run(["fetch", "blocks/stone", "--out", out, "--pbr"]).status, 0);
  assert.equal(fs.existsSync(path.join(root, "outside.png")), false);
});
