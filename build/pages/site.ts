import { basename } from "node:path";
import { escapeHtml, type IDocOutput } from "./cards";
import { metadata, sitemap } from "./metadata";
import { renderReference } from "./reference";
import { examples } from "./examples";

export async function bundlePages(data: IDocOutput, deployPath?: string): Promise<Map<string, string>> {
  const pages = import.meta.dir;
  const bundle = await Bun.build({
    entrypoints: ["index", "compare", "tools"].map(name => `${pages}/${name}.html`),
    target: "browser",
    naming: { entry: "[name].[ext]", chunk: "[name].[ext]", asset: "[name].[ext]" },
    external: ["./media/*"],
    minify: true,
  });

  // Insert schema markup after bundling to preserve whitespace in examples.
  const icon = await Bun.file(`${pages}/../../icon.svg`).bytes();
  const run = await Bun.file(`${pages}/run.html`).text();
  const rotate = await Bun.file(`${pages}/rotate.html`).text();
  const comparisons = examples.filter(example => example.comparison);
  const slots: Record<string, string> = {
    homeMetadata: metadata("home", data, deployPath),
    compareMetadata: metadata("compare", data, deployPath),
    toolsMetadata: metadata("tools", data, deployPath),
    description: escapeHtml(examples[0].description),
    favicon: `<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(icon).toString("base64")}">`,
    nav: await Bun.file(`${pages}/nav.html`).text(),
    rotate,
    viewer: (await Bun.file(`${pages}/viewer.html`).text()).replace("{{rotate}}", rotate),
    examples: examples.map(({ id, subject }, i) =>
      `<button data-example="${id}" aria-pressed="${i === 0}">${subject}</button>`).join("\n"),
    runs: ["A", "B"].map(letter => run.replaceAll("{{letter}}", letter)).join("\n"),
    comparisonOptions: comparisons.map(({ id, name, subject }) =>
      `<option value="${escapeHtml(id)}">${escapeHtml(name)} ${escapeHtml(subject.toLowerCase())}</option>`).join("\n"),
    defaultPrompt: escapeHtml(comparisons[0]?.comparison?.prompt ?? ""),
    reference: renderReference(data),
    version: data.version,
    count: String(data.tools.length),
  };
  const files = new Map<string, string>();
  files.set("sitemap.xml", sitemap());
  for (const file of bundle.outputs) {
    let source = await file.text();
    if (file.loader === "html") {
      source = source.replace(/{{(\w+)}}/g, (_, key: string) => {
        if (!Object.hasOwn(slots, key)) throw new Error(`Unknown template field: ${key}`);
        return slots[key];
      }).replace(/^[ \t]+\r?\n/gm, "");
    }
    files.set(basename(file.path), source);
  }
  return files;
}
