import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { desktopBundle } from "./plugins";
import { zodRuntimeProblem } from "./zod-runtime";

test("desktop bundle excludes archived prompts and shares one Zod 4 runtime with the SDK", async () => {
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

  expect(zodRuntimeProblem(inputs)).toBeNull();
  const locales = inputs.filter(path => path.includes("/zod/v4/locales/") && !path.endsWith("/index.js"));
  expect(locales.map(path => path.split("/").at(-1))).toEqual(["en.js"]);
  expect(inputs.filter(path => path.includes("/zod/v3/") || path.includes("/zod-to-json-schema/"))).toEqual([]);
});
