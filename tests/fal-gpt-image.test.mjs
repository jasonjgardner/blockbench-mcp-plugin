import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("rejects unsuccessful image downloads without saving an error body", (t) => {
  const out = mkdtempSync(join(tmpdir(), "fal-image-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const script = new URL("../skills/blockbench-gpt-image-textures/scripts/fal_gpt_image.mjs", import.meta.url);
  const runner = `
    globalThis.fetch = async (url) => url.startsWith("https://fal.run/")
      ? Response.json({images: [{url: "https://cdn.example/image.png"}]})
      : new Response("expired", {status: 403});
    process.argv = [process.execPath, ${JSON.stringify(script.pathname)}, "--prompt", "test", "--out", ${JSON.stringify(out)}];
    await import(${JSON.stringify(script.href)});
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", runner], {
    encoding: "utf8", env: { ...process.env, FAL_KEY: "test" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /403.*https:\/\/cdn\.example\/image\.png/);
  assert.deepEqual(readdirSync(out), []);
});
