import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { hasSkillCache } from "@/tests/helpers/skill-cache";
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer } from "@/server/server";
import { createHeadlessServer } from "@/headless/server";
import { ModelStore } from "@/headless/document/store";
import { BbRenderer } from "@/headless/render/bb-render";
import catalog from "@/skills/catalog.json";

test("the bundled skill index contains discovery metadata only", () => {
  expect(Object.keys(catalog).sort()).toEqual(["entries", "source"]);
  expect(catalog.source.repository).toBe("jasonjgardner/blockbench-mcp-project");
  expect(catalog.source.revision).toMatch(/^[0-9a-f]{40}$/);
  for (const entry of catalog.entries) {
    expect(Object.keys(entry).sort()).toEqual(["frontmatter", "resources", "uri"]);
    for (const file of entry.resources) expect(Object.keys(file).sort()).toEqual(["digest", "size", "uri"]);
  }
});

const factories = {
  desktop: () => createServer(),
  headless: () => createHeadlessServer(() => ({
    store: new ModelStore({ roots: [tmpdir()] }),
    renderer: new BbRenderer({ node: "node", concurrency: 1, timeoutMs: 1000 }),
    scratchDir: tmpdir(),
    aiDisclosure: false,
    clientName: () => "skills-test",
    webApp: { enabled: false, baseUrl: "https://web.blockbench.net/", inlineMax: 8000, browserMax: 2_000_000, launcherDir: tmpdir() },
    desktop: { mcpUrl: "http://127.0.0.1:9/bb-mcp" },
  })),
};

describe.each(Object.entries(factories))("%s Skills extension", (_name, factory) => {
  test("modern discovery exposes the complete pinned manifests", async () => {
    const handler = createMcpHandler(factory);
    const client = new Client({ name: "skills-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    const transport = new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    });
    try {
      await client.connect(transport);
      expect(client.getProtocolEra()).toBe("modern");
      const skills = new SkillsClient(client);
      expect(skills.supported).toBe(true);
      expect(skills.directoryRead).toBe(true);
      const listing = await skills.list();
      expect(listing.skills).toEqual(catalog.entries);
      expect(listing.invalid).toEqual([]);
      const use = listing.skills.find(entry => entry.frontmatter.name === "blockbench-use")!;
      const sibling = new URL("../blockbench-modeling/SKILL.md", use.uri);
      const modeling = (await skills.get(sibling.href)).skill;
      expect(modeling.frontmatter.name).toBe("blockbench-modeling");
      if (hasSkillCache) expect((await skills.read(modeling)).verified).toBe(true);
      expect(listing).toMatchObject({ ttlMs: 300_000, cacheScope: "public" });
      expect(listing.skills.some(entry => entry.uri === "skill://blockbench/blockbench-plugins/SKILL.md")).toBe(true);
      for (const entry of listing.skills) {
        expect((await skills.get(entry.uri)).skill).toEqual(entry);
        if (entry.resources === "dynamic") throw new Error("Bundled skills must have complete manifests.");
        expect(entry.resources.length).toBeLessThanOrEqual(512);
        expect(entry.resources.reduce((sum, file) => sum + file.size, 0)).toBeLessThanOrEqual(16_777_216);
        for (const file of entry.resources) {
          expect(file.uri).not.toContain("__pycache__");
          expect(file.uri).not.toContain("/node_modules/");
        }
      }
      const legacyResources = await client.listResources();
      expect(legacyResources.resources.filter(resource => resource.uri.startsWith("skill://"))).toHaveLength(catalog.entries.length);
    } finally {
      await client.close();
      await handler.close();
    }
  });

  test.skipIf(!hasSkillCache)("every file verifies against its pinned digest after skills:cache", async () => {
    const handler = createMcpHandler(factory);
    const client = new Client({ name: "skill-reads", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
        fetch: (url, init) => handler.fetch(new Request(url, init)),
      }));
      const skills = new SkillsClient(client);
      const published = new Set(catalog.entries.flatMap(skill => skill.resources.map(file => file.uri)));
      for (const entry of (await skills.list()).skills) {
        const resource = await skills.read(entry);
        expect(resource.verified).toBe(true);
        expect(resource.frontmatter).toEqual(entry.frontmatter);
        if (entry.resources === "dynamic") throw new Error("Expected a static manifest.");
        for (const file of entry.resources) {
          const read = await skills.read(entry, file.uri);
          expect(read.bytes.byteLength).toBe(file.size);
          expect(`sha256:${createHash("sha256").update(read.bytes).digest("hex")}`).toBe(file.digest);
          if (file.uri.endsWith(".md")) {
            const markdown = new TextDecoder().decode(read.bytes);
            for (const [, link] of markdown.matchAll(/\]\((\.\.?\/[^\s)]+)\)/g)) {
              const target = new URL(link, file.uri);
              target.hash = "";
              expect(published, `${file.uri} links to ${link}`).toContain(target.href);
            }
          }
        }
      }
    } finally {
      await client.close();
      await handler.close();
    }
  });

  test("directory reads are shallow and invalid skill, file, directory and cursor requests fail", async () => {
    const handler = createMcpHandler(factory);
    const client = new Client({ name: "skills-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
        fetch: (url, init) => handler.fetch(new Request(url, init)),
      }));
      const skills = new SkillsClient(client);
      const root = await skills.readDirectory("skill://blockbench/blockbench-albedo-to-pbr");
      expect(root.resources).toEqual(expect.arrayContaining([
        expect.objectContaining({ uri: "skill://blockbench/blockbench-albedo-to-pbr/SKILL.md", mimeType: "text/markdown" }),
        expect.objectContaining({ uri: "skill://blockbench/blockbench-albedo-to-pbr/scripts", mimeType: "inode/directory" }),
      ]));
      expect(root.resources.some(resource => resource.uri.includes("/scripts/"))).toBe(false);
      const shaders = await skills.readDirectory("skill://blockbench/blockbench-albedo-to-pbr/scripts/shaders");
      expect(shaders.resources.length).toBeGreaterThan(0);
      expect(shaders.resources.every(resource => resource.mimeType !== "inode/directory")).toBe(true);
      await expect(skills.get("skill://blockbench/missing/SKILL.md")).rejects.toMatchObject({ code: -32602 });
      await expect(skills.get("skill://blockbench/blockbench-use/references/formats-and-delivery.md")).rejects.toMatchObject({ code: -32602 });
      await expect(skills.readDirectory("skill://blockbench/blockbench-use/SKILL.md")).rejects.toMatchObject({ code: -32602 });
      await expect(skills.readDirectory("skill://blockbench/missing")).rejects.toMatchObject({ code: -32602 });
      await expect(skills.list({ cursor: "invalid" })).rejects.toMatchObject({ code: -32602 });
      await expect(client.readResource({ uri: "skill://blockbench/blockbench-use/no-such-file.md" })).rejects.toMatchObject({ code: -32602 });
      await expect(client.readResource({ uri: "skill://blockbench/blockbench-use/%2e%2e/package.json" })).rejects.toMatchObject({ code: -32602 });
    } finally {
      await client.close();
      await handler.close();
    }
  });

  test("legacy clients retain ordinary resource discovery and reads", async () => {
    const server = factory();
    const client = new Client({ name: "legacy-skills-test", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      expect(client.getProtocolEra()).toBe("legacy");
      const listing = await client.listResources();
      expect(listing.resources).toContainEqual(expect.objectContaining({ uri: "skill://blockbench/blockbench-use/SKILL.md" }));
      if (hasSkillCache) {
        const read = await client.readResource({ uri: "skill://blockbench/blockbench-use/SKILL.md" });
        expect(read.contents[0]).toMatchObject({ mimeType: "text/markdown", text: expect.stringContaining("name: blockbench-use") });
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
});
