import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { desktopBundle } from "./plugins";

test("desktop bundle excludes archived prompts and shares identical SDK Zod versions", async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../index.ts")],
    ...desktopBundle,
    external: ["three", "tinycolor2"],
    minify: true,
    metafile: true,
  });
  expect(build.success).toBe(true);
  expect(await build.outputs[0].text()).not.toContain("Bun.file(");
  const inputs = Object.keys(build.metafile!.inputs).map(path => path.replaceAll("\\", "/"));
  expect(inputs.some(path => path.endsWith("/server/dist/shimsBrowser.mjs"))).toBe(true);
  expect(inputs.some(path => path.endsWith("/server/dist/stdio.mjs"))).toBe(false);
  expect(inputs.filter(path => /(?:^|\/)prompts\/.*\.(?:md|json)$/.test(path))).toEqual([]);

  // Different SDK dependencies may legitimately require distinct Zod versions.
  const entries = inputs.filter(path => path.endsWith("/zod/v4/index.js"));
  const versions = await Promise.all(entries.map(async entry => {
    const pkg = await Bun.file(resolve(entry, "../../package.json")).json();
    return pkg.version;
  }));
  expect(versions.length).toBeGreaterThan(0);
  expect(new Set(versions).size).toBe(versions.length);
});
