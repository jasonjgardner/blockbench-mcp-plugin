import {
  escapeHtml, renderPromptCard, renderResourceCard, renderToolCard, slugify, type IDocOutput,
} from "./cards";

export function renderReference(data: IDocOutput): string {
  const categories = Object.entries(Object.groupBy(data.tools, (tool) => tool.category))
    .map(([name, tools]) => ({
      id: `cat-${slugify(name)}`,
      title: escapeHtml(name),
      tools: tools!,
    }));
  const stable = data.tools.filter((tool) => tool.status === "stable").length;
  const experimental = data.tools.filter((tool) => tool.status === "experimental").length;

  return /* html */ `
    <header class="reference-header">
      <h1>Tool reference</h1>
      <span>v${escapeHtml(data.version)}</span>
      <a href="./api.json">API JSON <span aria-hidden="true">↗</span></a>
    </header>
    <nav class="reference-index" aria-label="Reference">
      <label class="reference-search">
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
        </svg>
        <input id="search" type="search" aria-label="Search tools" placeholder="Search tools…" aria-controls="tools">
      </label>
      <div class="reference-links">
        <a href="#tools">Tools <span>${data.tools.length}</span></a>
        <a href="#prompts">Prompts <span>${data.prompts.length}</span></a>
        <a href="#resources">Resources <span>${data.resources.length}</span></a>
      </div>
      <details id="categories">
        <summary>Categories</summary>
        ${categories.map(({ id, title, tools }) =>
          `<a href="#${id}">${title} <span>${tools.length}</span></a>`
        ).join("\n")}
      </details>
    </nav>
    <div class="reference-sections">
      <section id="tools" aria-label="Tools" tabindex="-1">
        <p id="tool-results" role="status">${stable} stable · ${experimental} experimental</p>
        <button id="clear-search" type="button" hidden>Clear search</button>
        ${categories.map(({ id, title, tools }) => `
          <section id="${id}" class="category-section" tabindex="-1">
            <h2>${title}</h2>
            ${tools.map(renderToolCard).join("\n")}
          </section>`).join("\n")}
      </section>
      <section id="prompts" tabindex="-1">
        <h2>Prompts</h2>
        <p>Built-in prompts are deprecated. Discover agent skills through MCP Skills or call
          <code>resources/list</code> and <code>resources/read</code> with the advertised <code>skill://</code> URIs.</p>
        ${data.prompts.map(renderPromptCard).join("\n")}
      </section>
      <section id="resources" tabindex="-1">
        <h2>Resources</h2>
        ${data.resources.map(renderResourceCard).join("\n")}
      </section>
      <p class="reference-date">Generated from Zod schemas on
        <time datetime="${data.generatedAt}">${data.generatedAt.slice(0, 10)}</time>
      </p>
    </div>`;
}
