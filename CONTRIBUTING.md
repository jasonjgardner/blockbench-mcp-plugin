# Contributing to Blockbench MCP Plugin

Thank you for improving the Blockbench MCP plugin. This project uses TypeScript and Bun. Please keep changes focused, documented, and easy to verify inside Blockbench.

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/jasonjgardner/blockbench-mcp-plugin)

## Prerequisites
- Bun installed: https://bun.sh/
- Blockbench (desktop) for local testing.

## Setup & Development
```sh
bun install                # install deps
bun run dev                # build once with sourcemaps
bun run dev:watch          # rebuild on change (watch mode)
bun run build              # minified production build to dist/mcp.js
bun run docs:build         # generate the GitHub Pages site and docs/api.json
bun run docs:serve         # preview the built site at the printed URL (default port 4173)
```

For MCP Inspector (optional):
```sh
bunx @modelcontextprotocol/inspector
```
Default server transport (when plugin is loaded): `http://localhost:3000/bb-mcp`.

Local testing in Blockbench: File → Plugins → Load Plugin from File → select `dist/mcp.js`.

## Project Structure
- `index.ts`: Plugin entry; registers server, UI, settings.
- `server/`: MCP server implementation.
  - `server.ts`: McpServer singleton (official MCP SDK).
  - `tools.ts`: Tool module aggregator importing domain-specific tools.
  - `tools/`: Tool implementations by domain (animation, camera, cubes, element, import, mesh, paint, project, texture, ui, uv).
  - `resources.ts`: MCP resource definitions.
  - `prompts.ts`: Compatibility registration for deprecated prompts.
  - `net.ts`: HTTP server and transport handling.
- `ui/`: Panel, settings, and status bar UI.
- `lib/`: Shared utilities, factories (`createTool`, `createResource`, `createPrompt`), and Zod schemas.
- `macros/`: Build-time macros for plugin assets.
- `dist/`: Build outputs (`mcp.js`, maps, copied assets).

## GitHub Pages

Edit the HTML, CSS, and TypeScript in `build/pages/`. Bun bundles the landing page, comparison page and tool reference into `docs/`. The reference and API JSON share the schemas in `build/docs-manifest.ts`. Keep site links relative so they also work under release and pull request URLs.

`build/pages/metadata.ts` generates the canonical links, social cards, structured data and root sitemap. Keep the 1200 × 630 share card in `docs/media/social.png` and the 180 × 180 home screen icon in `docs/media/apple-touch-icon.png`. Update the image description when replacing the card. The deploy workflow passes `PAGES_DEPLOY_PATH` so PR previews can use their own card URLs and request `noindex`.

Check all three pages with Tab and Shift+Tab, 200% text size and reduced motion. On iPhone, check portrait and landscape with Safari's toolbar expanded and collapsed. Confirm the navigation, film controls and comparison controls clear the safe areas. Test the Rotate controls without dragging and verify a direct tool link lands below the search bar.

The M-35 showcase lives in `docs/media/`. The MP4 and WebP poster use an 8:5 frame with the title area on the left. To replace the film, update the video, poster, play link, duration and accessible description in `build/pages/index.html`. The browser loads `camera.json` on demand to replay the Body, Lens and Controls groups in order. Keep its part names in sync with the downloadable `camera.bbmodel`. The viewer and film add surface finishes and lettering to the editable geometry.

Run `bun run docs` to rebuild and preview the site. Scroll through Demo, Agent build, and 3D viewer in both directions. Check that the chapter buttons follow the viewport and jump to the matching section. Test reduced motion, video playback, model rotation, and both installation guides. Search for `get_capabilities` in the reference, then check that `/#tool-get_capabilities` still opens that tool on a narrow screen.

### Gallery and AI comparisons

The gallery follows the order in `build/pages/examples.ts`. Keep the M-35 first for the build replay. Each example needs matching `<id>.json` geometry, a `<id>.bbmodel` download and a `<id>-still.webp` fallback in `docs/media/`. The camera uses the existing `m35-still.webp`. Assign the `paint` material to parts that respond to the four finish swatches. Downloads keep the original materials.

Open `compare.html?example=radio` to link directly to a comparison brief. The optional `finish` parameter preserves the gallery color on the return trip. The comparison page keeps each example’s files and labels separate in memory. Shared links never include local files or labels.

Set `comparison.prompt` to enable **Compare AI outputs** for an example. Omit `comparison` to hide that action. Give the prompt to two independent sessions with the same MCP tools and settings. Keep **Disclose AI Usage** on and open each uncompressed `.bbmodel` in its own slot. Reloading clears the local files. It shows static cubes and meshes with embedded PNGs, fits each model independently and links rotation and zoom. External textures appear gray.

Local and published runs require the top-level boolean `ai_used: true`. The viewer reads the comma-separated MCP client names in `ai_agents` and shows “Unknown MCP client” when no usable names are present. The client may omit the model or version. Editing a label keeps the original attribution visible and leaves the file unchanged.

To include an approved pair in the published site, keep the exact prompt used for those runs, put the two files in `docs/media/` and add `runs: [{ file: "run-a.bbmodel" }, { file: "run-b.bbmodel" }]` inside that example's `comparison`. Each run can include an optional `label` for the specific model and version. Run `bun test build/pages` and `bun run docs:build`. Check the prompt, labels, downloads and paired controls before publishing.

## Adding Tools
Use `createTool()` from `lib/factories.ts`. Tools are organized by domain in `server/tools/` (e.g., `animation.ts`, `paint.ts`, `mesh.ts`). Each domain file exports a registration function that is called from `server/tools.ts`.

Example tool in a domain file (e.g., `server/tools/example.ts`):
```ts
import { z } from "zod";
import { createTool } from "@/lib/factories";

export function registerExampleTools() {
  createTool("example", {
    description: "Does something useful",
    annotations: { title: "Example" },
    parameters: z.object({ name: z.string() }),
    async execute({ name }) {
      return `Hello, ${name}!`;
    },
  });
}
```
Then import and call the registration function in `server/tools.ts`.

- Naming: Tools are registered with the name you provide (no automatic prefix).
- Validate inputs with `zod`. Avoid blocking UI during execution.

### Undo transactions
Use `runUndoableEdit()` from `lib/undo.ts` for model/bitmap mutations, and
`runUndoableTextureSelection()` from `lib/texture-selection-undo.ts` for texture
pixel masks. The latter snapshots the texture by UUID, so Undo/Redo works in
Edit mode even when the UV editor is empty or shows another texture. It relies
on Blockbench's `UndoSystem.selectionSave` and mirrors native selection-history
bookkeeping and events. It records nothing when Undo Selection is disabled,
during an Edit Session, or while a selection save is loading or already pending.

To verify in Blockbench: enable Settings > Edit > Undo Selection, create a
texture in Edit mode, and call `texture_selection` with a rectangle. Undo must
clear the mask without removing the texture; Redo must restore it. Repeat in
Paint mode and with Undo Selection disabled (no selection entry expected).

### From another Blockbench plugin
Other plugins register tools at runtime through the `MCP` global and the `MCP_QUEUE` bootstrap array; see the README section "Extending from another plugin" for the author-facing guide. The contract is `lib/mcp-api.d.ts` (copied to `dist/blockbench-mcp-api.d.ts` and published with releases), the runtime is `lib/plugin-api.ts`, and `lib/plugin-api.test.ts` covers load order, ownership cleanup, live-session propagation and validation. Keep the `.d.ts` and the runtime in step: `lib/plugin-api.ts` imports its types from the `.d.ts`, so a drift fails `tsc`.

## Adding Resources
Use `createResource()` from `lib/factories.ts` in `server/resources.ts`:
```ts
import { createResource } from "@/lib/factories";

createResource("example", {
  uriTemplate: "example://{id}",
  title: "Example Resource",
  description: "Description of the resource",
  async listCallback() {
    // Return list of available resources
    return { resources: [{ uri: "example://1", name: "Item 1" }] };
  },
  async readCallback(uri, { id }) {
    // Return resource content
    return { contents: [{ uri: uri.href, text: JSON.stringify({ id }) }] };
  },
});
```
See existing `projects`, `nodes`, and `textures` examples in `server/resources.ts`.

## Adding agent skills

Contribute workflow instructions and supporting files to the [Blockbench MCP project](https://github.com/jasonjgardner/blockbench-mcp-project/tree/main/skills). Each skill has a `SKILL.md` entry point. Use the skill catalog to advertise it to clients.

The legacy prompt names and arguments in `lib/legacyPrompts.ts` support older desktop clients. Keep the archived `prompts/` Markdown out of the build.

## Style & Commits
- TypeScript strict mode; ESNext modules; use the `@/*` path alias.
- 2-space indentation; explicit return types where reasonable.
- Conventional commits: `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`. Be specific.

## Pull Requests
- Describe scope and intent, link related issues.
- Add repro and verification steps; include screenshots/GIFs for UI changes.
- Call out new tools, resources, settings, or breaking changes.

## Manual Verification Checklist
- Build: `bun run build` (or `bun run dev`) and confirm `dist/mcp.js` updates.
- Load: In Blockbench → File → Plugins → Load Plugin from File → pick `dist/mcp.js`.
- Settings: Confirm MCP port/endpoint under Settings → General (defaults `3000` and `/bb-mcp`).
- Server: Open the MCP panel; ensure server shows connected when a client attaches.
- Tools: Verify new tool appears with a readable title. Using MCP Inspector, call the tool with a small sample payload; confirm no errors and expected side effects (and Undo works when applicable).
- Resources: In Inspector, resolve a sample URI (e.g., `nodes://<id>` or `textures://<name>`); confirm autocompletion and returned data.
- Skills: Find `blockbench-use` in `resources/list`, read its advertised URI, and confirm that `model_creation_strategy` points to it.
- UI: Sanity check layout in light/dark themes; verify tool status badges and descriptions render and truncate gracefully.

## Required Desktop Checks Before Releases

Tag deployments require a passing local desktop record in `releases/desktop-smoke.json`.

1. Finish the source changes and set the intended version in `package.json`.
2. Run `bun install --frozen-lockfile` and `bun run build`.
3. Load or reload this repository's `dist/mcp.js` in Blockbench desktop. Reconnect existing MCP clients after reloading.
4. Run `bun run release:smoke`. For a custom server address, append its URL, for example `bun run release:smoke http://localhost:3100/bb-mcp`.
5. Review the passing record and outputs in `artifacts/`. Commit the record together with the tested source, and make that the last commit: any later change, even to a comment, moves the source fingerprint and CI rejects the tag.
6. Run `bun run release:tag` (add `--push` to push it). It runs the same verification as CI against the committed tree, refuses a dirty checkout or an existing tag, and only then creates `v<version>`.

The command checks the loaded plugin's source build ID, production build mode and desktop environment, runs Bun regression tests and the animation, action, PBR, MCP identity, and read-only inspection suites, then writes the record. Animation checks exercise real rig rotation, playback, keyframe data, and undo/redo. The live suites create separate temporary projects and leave the MCP identity project open. Save other work before testing. A failed repeat replaces the prior passing record with a failed result.

The tag workflow runs regression tests and rejects missing, failed, incomplete, or stale desktop evidence before deployment. Changes to runtime source, assets, dependencies, build scripts, tests, or the deployment workflow require a rebuild, reload, and fresh run. The fingerprint normalizes checkout line endings; it excludes generated docs, archived prompt Markdown, and the receipt itself.

The record includes the tested local bundle hash, Bun version, Blockbench version/platform, timestamps, and individual assertions. CI verifies the source fingerprint and version tag; it rebuilds the release and does not require a byte-identical bundle across platforms. This is a reviewable maintainer test record, not a signed desktop attestation. Generated models, screenshots, and raw logs remain ignored under `artifacts/`; the small release record is tracked in Git.
