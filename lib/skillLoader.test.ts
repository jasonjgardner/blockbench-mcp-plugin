import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { SkillResourceEntry } from "@modelcontextprotocol/server/ext/skills";
import { createSkillLoader } from "./skillLoader";

const source = { repository: "jasonjgardner/blockbench-mcp-project", revision: "0123456789abcdef0123456789abcdef01234567" };
const baseUrl = `https://cdn.jsdelivr.net/gh/jasonjgardner/blockbench-mcp-project@${source.revision}/skills/`;
const githubBase = `https://raw.githubusercontent.com/${source.repository}/${source.revision}/skills/`;
const markdown = new TextEncoder().encode("# Blockbench\n");

function entry(bytes: Uint8Array, path = "blockbench-use/SKILL.md"): SkillResourceEntry {
  return {
    uri: `skill://blockbench/${path}`,
    size: bytes.byteLength,
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
}

/** A per-loader fake, so tests never patch global fetch or make real requests. */
function cdn(...responses: (Response | Error)[]) {
  const requests: string[] = [];
  const options: (RequestInit | undefined)[] = [];
  const fetch = async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
    options.push(init);
    requests.push(input instanceof Request ? input.url : String(input));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected skill request");
    if (response instanceof Error) throw response;
    return response;
  };
  return { requests, options, fetch: fetch as typeof globalThis.fetch };
}

describe("skill file loader", () => {
  test("rejects other repositories, branches and malformed commit pins before any I/O", () => {
    const remote = cdn();
    const pins = [
      { ...source, repository: "jasonjgardner/blockbench-mcp-plugin" },
      { ...source, repository: source.repository + "/../other" },
      ...["main", "v1.10.1", source.revision.slice(1), source.revision + "a", source.revision.toUpperCase(),
        "z".repeat(40), "../" + source.revision, source.revision + "\n"].map(revision => ({ ...source, revision })),
    ];
    for (const pin of pins) {
      expect(() => createSkillLoader({ source: pin, fetch: remote.fetch })).toThrow("Invalid skill source");
    }
    expect(remote.requests).toEqual([]);
  });

  test("does no I/O until read, then prefers verified bytes from the digest cache", async () => {
    const remote = cdn();
    const paths: string[] = [];
    const read = createSkillLoader({
      source, fetch: remote.fetch, cdnEnabled: () => true,
      readLocal: async (path, root) => { paths.push(`${root}/${path}`); return markdown; },
    });
    expect(paths).toEqual([]);
    expect(remote.requests).toEqual([]);
    const file = entry(markdown, "blockbench-use/references/UV%20scale.md");
    expect(await read(file)).toEqual(markdown);
    expect(paths).toEqual([`.skill-cache/${source.revision}/${file.digest.slice(7)}`]);
    expect(remote.requests).toEqual([]);
  });

  test("a missing local file uses the pinned CDN path and coalesces concurrent reads", async () => {
    const bytes = Uint8Array.of(0, 255, 128, 13, 10, 0);
    const file = entry(bytes, "blockbench-use/assets/sample%20data.bin");
    const remote = cdn(new Response(bytes));
    const read = createSkillLoader({
      source, readLocal: async () => undefined, fetch: remote.fetch, cdnEnabled: () => true,
    });
    expect(remote.requests).toEqual([]);
    expect(await Promise.all([read(file), read({ ...file })])).toEqual([bytes, bytes]);
    expect(remote.requests).toEqual([baseUrl + "blockbench-use/assets/sample%20data.bin"]);
  });

  test("a 403 for render.cmd falls back to the pinned GitHub file once and caches verified bytes", async () => {
    const path = "blockbench-new-model/assets/render.cmd";
    const file = entry(markdown, path);
    const remote = cdn(new Response(null, { status: 403 }), new Response(markdown));
    const read = createSkillLoader({ source, fetch: remote.fetch });

    expect(await Promise.all([read(file), read({ ...file })])).toEqual([markdown, markdown]);
    expect(await read(file)).toEqual(markdown);
    expect(remote.requests).toEqual([baseUrl + path, githubBase + path]);
    for (const init of remote.options) {
      expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test("a CDN transport failure retries the same encoded path on GitHub", async () => {
    const path = "blockbench-use/assets/sample%20data%23a.bin";
    const bytes = Uint8Array.of(0, 255, 13, 10);
    const remote = cdn(new TypeError("Network unavailable"), new Response(bytes));
    const read = createSkillLoader({ source, fetch: remote.fetch });
    expect(await read(entry(bytes, path))).toEqual(bytes);
    expect(remote.requests).toEqual([baseUrl + path, githubBase + path]);
  });

  test("disabling downloads while the CDN request is pending prevents the GitHub request", async () => {
    let enabled = true;
    let requests = 0;
    const fetch = async () => {
      requests++;
      enabled = false;
      return new Response(null, { status: 403 });
    };
    const read = createSkillLoader({ source, fetch: fetch as typeof globalThis.fetch, cdnEnabled: () => enabled });
    await expect(read(entry(markdown))).rejects.toThrow("HTTP 403");
    expect(requests).toBe(1);
  });

  test("each source revision reads its own local cache and CDN snapshot", async () => {
    const remote = cdn(new Response(markdown));
    const paths: string[] = [];
    const readLocal = async (path: string, root: string) => {
      paths.push(`${root}/${path}`);
      return root === `.skill-cache/${source.revision}` ? markdown : undefined;
    };
    const revision = "b".repeat(40);
    const current = createSkillLoader({ source, readLocal, fetch: remote.fetch });
    const next = createSkillLoader({ source: { ...source, revision }, readLocal, fetch: remote.fetch });
    const file = entry(markdown);
    expect(await current(file)).toEqual(markdown);
    expect(await next(file)).toEqual(markdown);
    expect(paths).toEqual([
      `.skill-cache/${source.revision}/${file.digest.slice(7)}`,
      `.skill-cache/${revision}/${file.digest.slice(7)}`,
    ]);
    expect(remote.requests).toEqual([
      `https://cdn.jsdelivr.net/gh/jasonjgardner/blockbench-mcp-project@${revision}/skills/blockbench-use/SKILL.md`,
    ]);
  });

  test("CDN access can be disabled without blocking local reads", async () => {
    const remote = cdn();
    const read = createSkillLoader({
      source, fetch: remote.fetch, cdnEnabled: () => false,
      readLocal: async digest => digest === entry(markdown).digest.slice(7) ? markdown : undefined,
    });
    expect(await read(entry(markdown))).toEqual(markdown);
    await expect(read(entry(Uint8Array.of(42), "blockbench-use/assets/a.bin"))).rejects.toThrow();
    expect(remote.requests).toEqual([]);
  });

  const valid = entry(markdown);
  // Isolate the two checks. In each case just one manifest field disagrees with the bytes.
  const invalid = [
    { reason: "size", file: { ...valid, size: valid.size + 1 } },
    { reason: "digest", file: { ...valid, digest: entry(Uint8Array.of(0)).digest } },
  ];
  for (const { reason, file } of invalid) {
    test(`a local ${reason} mismatch fails without a CDN fallback`, async () => {
      const remote = cdn();
      const read = createSkillLoader({
        source, readLocal: async () => markdown, fetch: remote.fetch, cdnEnabled: () => true,
      });
      await expect(read(file)).rejects.toThrow();
      expect(remote.requests).toEqual([]);
    });

    test(`a CDN ${reason} mismatch fails even when the other field matches`, async () => {
      const remote = cdn(new Response(markdown));
      const read = createSkillLoader({ source, fetch: remote.fetch, cdnEnabled: () => true });
      await expect(read(file)).rejects.toThrow();
      expect(remote.requests).toHaveLength(1);
    });
  }

  test("HTTP and integrity failures leave the same file eligible for retry from the CDN", async () => {
    const wrongBytes = markdown.slice();
    wrongBytes[0] ^= 1;
    const remote = cdn(
      new Response(null, { status: 503 }),
      new Response(null, { status: 404 }),
      new Response(wrongBytes),
      new Response(markdown),
    );
    const read = createSkillLoader({ source, fetch: remote.fetch });
    await expect(read(valid)).rejects.toThrow("raw.githubusercontent.com failed (HTTP 404)");
    await expect(read(valid)).rejects.toThrow("Digest mismatch");
    expect(await read(valid)).toEqual(markdown);
    const path = "blockbench-use/SKILL.md";
    expect(remote.requests).toEqual([baseUrl + path, githubBase + path, baseUrl + path, baseUrl + path]);
  });

  test.each([
    { bytes: markdown.slice(1), error: "Size mismatch" },
    { bytes: new Uint8Array(markdown.length), error: "Digest mismatch" },
    { bytes: new Uint8Array(markdown.length + 1), error: "exceeds the advertised size" },
  ])("rejects GitHub bytes on $error without caching them", async ({ bytes, error }) => {
    const remote = cdn(new Response(null, { status: 403 }), new Response(bytes), new Response(markdown));
    const read = createSkillLoader({ source, fetch: remote.fetch });
    await expect(read(valid)).rejects.toThrow(error);
    expect(await read(valid)).toEqual(markdown);
    expect(remote.requests).toHaveLength(3);
  });

  test("oversized downloads are rejected before caching", async () => {
    const remote = cdn(new Response(new Uint8Array(valid.size + 1)), new Response(markdown));
    const read = createSkillLoader({ source, fetch: remote.fetch });
    await expect(read(valid)).rejects.toThrow("exceeds the advertised size");
    expect(await read(valid)).toEqual(markdown);
    expect(await read(valid)).toEqual(markdown);
    expect(remote.requests).toHaveLength(2);
  });

  test("paths cannot leave a skill directory", async () => {
    const remote = cdn();
    const accessed: string[] = [];
    const read = createSkillLoader({
      source, fetch: remote.fetch,
      readLocal: async path => { accessed.push(path); return undefined; },
    });
    for (const path of ["a/../b", "a/%2e%2e/b", "a/%2fetc", "a/b%5cc"]) {
      await expect(read(entry(markdown, path))).rejects.toThrow("Invalid skill file path");
    }
    for (const uri of ["skill://other/blockbench-use/SKILL.md", "skill://blockbench/SKILL.md"]) {
      await expect(read({ ...entry(markdown), uri })).rejects.toThrow("Invalid skill file path");
    }
    expect(accessed).toEqual([]);
    expect(remote.requests).toEqual([]);
  });
});
