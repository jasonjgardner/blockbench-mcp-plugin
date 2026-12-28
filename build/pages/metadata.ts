import { escapeHtml, type IDocOutput } from "./cards";

const site = "Blockbench MCP Plugin";
const root = "https://jasonjgardner.github.io/blockbench-mcp-plugin/";
const paths = { home: "", compare: "compare.html", tools: "tools.html" };

export function sitemap(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${Object.values(paths).map(path => `  <url><loc>${root}${path}</loc></url>`).join("\n")}
</urlset>
`;
}

export function metadata(page: keyof typeof paths, data: IDocOutput, deployPath?: string): string {
  // Nightly and release copies share the stable URLs. Keep PR cards self-contained.
  const preview = /^pr\/\d+$/.test(deployPath ?? "");
  const base = preview ? `${root}${deployPath}/` : root;
  const url = base + paths[page];
  const image = base + "media/social.png";
  const alt = "Blockbench MCP Plugin — 3D modeling with AI agents. An orange M-35 camera modeled in Blockbench.";
  const { title, description, theme } = {
    home: {
      title: `${site} · 3D modeling with AI agents`,
      description: "Connect your AI agent to Blockbench with the open-source Model Context Protocol plugin. Try the 3D viewer and learn to build, texture, and animate models.",
      theme: "#141311",
    },
    compare: {
      title: `Compare AI outputs · ${site}`,
      description: "Copy a reusable Blockbench prompt, then compare two AI-generated .bbmodel files side by side. Rotate and zoom both models locally in your browser.",
      theme: "#f4f3ed",
    },
    tools: {
      title: `Tool reference · ${site}`,
      description: `Search ${data.tools.length} Blockbench MCP tools by name or parameter. Explore tool inputs, prompts, resources, and the machine-readable API reference.`,
      theme: "#151514",
    },
  }[page];
  const project = {
    "@type": "SoftwareSourceCode",
    name: site,
    url: base,
    codeRepository: "https://github.com/jasonjgardner/blockbench-mcp-plugin",
    license: "https://www.gnu.org/licenses/gpl-3.0.html",
    programmingLanguage: "TypeScript",
  };
  const schema = {
    "@context": "https://schema.org",
    "@type": page === "tools" ? "TechArticle" : "WebPage",
    name: title, description, url, image, inLanguage: "en",
    [page === "home" ? "mainEntity" : "about"]: project,
  };
  // Opt into page transitions before the browser requests external stylesheets.
  return `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <style>@view-transition { navigation: auto; }</style>
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="${preview ? "noindex" : "max-image-preview:large"}">
  <link rel="canonical" href="${url}">
  <meta name="theme-color" content="${theme}">
  <meta name="format-detection" content="telephone=no">
  <meta name="apple-mobile-web-app-title" content="Blockbench MCP">
  <link rel="apple-touch-icon" sizes="180x180" href="./media/apple-touch-icon.png">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${site}">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${alt}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${alt}">
  <script type="application/ld+json">${JSON.stringify(schema).replaceAll("<", "\\u003c")}</script>
  <link rel="stylesheet" href="https://unpkg.com/open-props">`;
}
