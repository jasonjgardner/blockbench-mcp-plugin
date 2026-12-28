import { expect, test } from "bun:test";
import { pngSize } from "../../lib/png";
import { metadata } from "./metadata";
import { bundlePages } from "./site";
import type { ExampleModel } from "./viewport";
import { examples } from "./examples";
import { importModel } from "./import-model";

test("Bun emits linked landing, comparison and tool reference pages", async () => {
  const pages = await bundlePages({
    version: "1.2.3",
    generatedAt: new Date(0).toISOString(),
    tools: [{
      name: "sample_tool",
      title: "Sample tool",
      status: "stable",
      description: "Values < 10",
      category: "Demo & Test",
      annotations: { readOnlyHint: true },
      parameters: {
        definitions: { sample_tool: { properties: { size: { type: "number" } }, required: ["size"] } },
      },
    }],
    prompts: [],
    resources: [],
  });
  for (const name of ["index", "compare", "tools"]) {
    const html = pages.get(`${name}.html`)!;
    const url = "https://jasonjgardner.github.io/blockbench-mcp-plugin/" + (name === "index" ? "" : `${name}.html`);
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).toContain(`<meta property="og:url" content="${url}">`);
    expect(html).toContain('property="og:image:alt"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).not.toMatch(/noindex|maximum-scale|user-scalable/);
    expect(html).toContain(`class="skip" href="#${name === "index" ? "install" : name}"`);
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)![1]);
    expect(schema.url).toBe(url);
    expect(html).toContain(`<title>${schema.name}</title>`);
    expect(html).toContain(`property="og:image" content="${schema.image}"`);
    expect(pages.get("sitemap.xml")).toContain(`<loc>${url}</loc>`);
    expect(html).not.toContain("{{");
    expect(html).toContain(`href="./${name}.css"`);
    expect(html).toContain(`src="./${name}.js"`);
    expect(html).toContain("@view-transition { navigation: auto; }");
    expect(html).toContain("https://unpkg.com/open-props");
    expect(pages.get(`${name}.js`)?.length).toBeGreaterThan(0);
  }

  const home = pages.get("index.html")!;
  expect(home).toContain("v1.2.3");
  expect(home).toContain('href="./tools.html"');
  const order = ['id="showcase"', 'id="intro"', 'id="process"', 'id="inspect"',
    'id="install"', 'id="features"', 'class="reference-cta"'];
  let last = -1;
  for (const marker of order) {
    const index = home.indexOf(marker);
    expect(index).toBeGreaterThan(last);
    last = index;
  }
  const chapters = Array.from(home.matchAll(/<button data-scene="[^"]+"[^>]+aria-controls="([^"]+)">([^<]+)<\/button>/g),
    ([, id, title]) => [id, title]);
  expect(chapters).toEqual([["intro", "Demo"], ["process", "Agent build"], ["inspect", "3D viewer"]]);
  const css = pages.get("index.css")!;
  expect(css).toContain("scroll-snap-type:");
  expect(css).toContain("animation-timeline:");
  // Some Bun versions drop keyframes containing named timeline ranges.
  expect(css).not.toMatch(/@keyframes [\w-]+\s*\{\s*\}/);
  expect(css).toMatch(/@keyframes camera-in\s*\{[^}]+translate/);
  expect(home).toContain('href="./media/camera.bbmodel"');
  expect(Array.from(home.matchAll(/data-example="([^"]+)"/g), match => match[1]))
    .toEqual(examples.map(example => example.id));
  expect(home).toContain('href="./compare.html"');
  expect(home).not.toContain("<dialog");
  expect(home).not.toContain('accept=".bbmodel"');
  const comparison = pages.get("compare.html")!;
  expect(comparison).toContain("<h1>Compare AI outputs</h1>");
  expect(comparison).toContain('href="./#inspect"');
  expect(comparison.match(/accept="\.bbmodel"/g)).toHaveLength(2);
  expect(comparison).toContain('id="run-prompt"');
  expect(Array.from(comparison.matchAll(/<option value="([^"]+)"/g), match => match[1]))
    .toEqual(examples.filter(example => example.comparison).map(example => example.id));
  for (const [, path] of home.matchAll(/(?:src|poster|href)="\.\/(media\/[^"]+)"/g)) {
    expect(await Bun.file(`${import.meta.dir}/../../docs/${path}`).exists()).toBe(true);
  }

  const reference = pages.get("tools.html")!;
  expect(reference).toContain('id="cat-demo-test"');
  expect(reference).toContain('id="tool-sample_tool"');
  expect(reference).toContain("Values &lt; 10");
  expect(reference).toContain('aria-label="Parameters for sample_tool"');
  expect(reference).toContain('<th class="col-name" scope="row" role="rowheader">size</th>');
  expect(reference).toContain('href="./api.json"');
});

test("share card and Apple touch icon match their declared sizes", async () => {
  const size = async (name: string) => pngSize(await Bun.file(`${import.meta.dir}/../../docs/media/${name}.png`).bytes());
  expect(await size("social")).toEqual({ width: 1200, height: 630 });
  expect(await size("apple-touch-icon")).toEqual({ width: 180, height: 180 });
});

test("PR previews use their own cards and stay out of search results", () => {
  const data = { version: "1", generatedAt: "", tools: [], prompts: [], resources: [] };
  const tags = metadata("tools", data, "pr/24");
  expect(tags).toContain('name="robots" content="noindex"');
  expect(tags).toContain("/pr/24/media/social.png");
  expect(tags).toContain("/pr/24/tools.html");
  for (const path of ["nightly", "releases/v1.0.0"]) {
    expect(metadata("tools", data, path)).toEqual(metadata("tools", data));
  }
});

test("every gallery example has a matching editable model, finish and comparison assets", async () => {
  const root = `${import.meta.dir}/../../docs/media`;
  const ids = new Set(examples.map(example => example.id));
  expect(ids.size).toBe(examples.length);
  expect(examples[0].id).toBe("camera");
  for (const { id, comparison } of examples) {
    const model: ExampleModel = await Bun.file(`${root}/${id}.json`).json();
    expect(model.materials.paint).toBe("#fa5109");
    expect(model.parts.some(part => part.material === "paint")).toBe(true);
    expect(model.parts.every(part => Object.hasOwn(model.materials, part.material))).toBe(true);
    const file = importModel(await Bun.file(`${root}/${id}.bbmodel`).text());
    expect(file.cubes + file.meshes).toBe(model.parts.length);
    if (!comparison) continue;
    expect(comparison.prompt).toContain("Blockbench MCP");
    expect(comparison.prompt).toContain(".bbmodel");
    for (const { label, file } of comparison.runs ?? []) {
      if (label !== undefined) expect(label.trim()).not.toBe("");
      expect(file).toMatch(/^[\w-]+\.bbmodel$/);
      expect(importModel(await Bun.file(`${root}/${file}`).text()).indices.length).toBeGreaterThan(0);
    }
  }
});

test("the replay matches the parts in the downloadable Blockbench project", async () => {
  const path = `${import.meta.dir}/../../docs/media/camera`;
  const { parts }: ExampleModel = await Bun.file(`${path}.json`).json();
  const model = await Bun.file(`${path}.bbmodel`).json();
  expect(model.ai_used).toBe(true);
  // The headless editor appends a number to repeated names such as grip ribs.
  const names = model.elements.map(({ name }: { name: string }) => name.replace(/ \d+$/, ""));
  expect(names).toEqual(parts.map(part => part.name));
  for (const [i, group] of ["Body", "Lens", "Controls"].entries()) {
    expect(model.groups[i].name).toBe(group);
    expect(model.outliner[i].children).toHaveLength(parts.filter(part => part.group === group).length);
  }
});
