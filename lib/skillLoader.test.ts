import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { SkillResourceEntry } from "@modelcontextprotocol/server/ext/skills";
import { createSkillLoader } from "./skillLoader";

const baseUrl = "https://cdn.example.com/repo@sha/skills/";
const markdown = new TextEncoder().encode("# Blockbench\n");

function entry(bytes: Uint8Array, path = "blockbench-use/SKILL.md"): SkillResourceEntry {
  return {
    uri: `skill://${path}`,
    size: bytes.byteLength,
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
}

/** A per-loader fake, so tests never patch global fetch or make real requests. */
function cdn(...responses: Response[]) {
  const requests: string[] = [];
  const fetch = async (input: Request | URL | string): Promise<Response> => {
    requests.push(input instanceof Request ? input.url : String(input));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected CDN request");
    return response;
  };
  return { requests, fetch: fetch as typeof globalThis.fetch };
}

describe("skill file loader", () => {
  test("does no I/O until read, then prefers local bytes and decodes path segments", async () => {
    const remote = cdn();
    const paths: string[] = [];
    const read = createSkillLoader({
      baseUrl, fetch: remote.fetch, cdnEnabled: () => true,
      readLocal: async path => { paths.push(path); return markdown; },
    });
    expect(paths).toEqual([]);
    expect(remote.requests).toEqual([]);
    const file = entry(markdown, "blockbench-use/references/UV%20scale.md");
    expect(await read(file)).toEqual(markdown);
    expect(paths).toEqual(["blockbench-use/references/UV scale.md"]);
    expect(remote.requests).toEqual([]);
  });

  test("a missing local file uses the pinned CDN path and coalesces concurrent reads", async () => {
    const bytes = Uint8Array.of(0, 255, 128, 13, 10, 0);
    const file = entry(bytes, "blockbench-use/assets/sample%20data.bin");
    const remote = cdn(new Response(bytes));
    const read = createSkillLoader({
      baseUrl, readLocal: async () => undefined, fetch: remote.fetch, cdnEnabled: () => true,
    });
    expect(remote.requests).toEqual([]);
    expect(await Promise.all([read(file), read({ ...file })])).toEqual([bytes, bytes]);
    expect(remote.requests).toEqual([baseUrl + "blockbench-use/assets/sample%20data.bin"]);
  });

  test("CDN access can be disabled without blocking local reads", async () => {
    const remote = cdn();
    const read = createSkillLoader({
      baseUrl, fetch: remote.fetch, cdnEnabled: () => false,
      readLocal: async path => path === "blockbench-use/SKILL.md" ? markdown : undefined,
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
        baseUrl, readLocal: async () => markdown, fetch: remote.fetch, cdnEnabled: () => true,
      });
      await expect(read(file)).rejects.toThrow();
      expect(remote.requests).toEqual([]);
    });

    test(`a CDN ${reason} mismatch fails even when the other field matches`, async () => {
      const remote = cdn(new Response(markdown));
      const read = createSkillLoader({ baseUrl, fetch: remote.fetch, cdnEnabled: () => true });
      await expect(read(file)).rejects.toThrow();
      expect(remote.requests).toHaveLength(1);
    });
  }

  test("HTTP and integrity failures leave the same file eligible for retry", async () => {
    const wrongBytes = markdown.slice();
    wrongBytes[0] ^= 1;
    const remote = cdn(
      new Response(markdown, { status: 503 }),
      new Response(wrongBytes),
      new Response(markdown),
    );
    const read = createSkillLoader({ baseUrl, fetch: remote.fetch, cdnEnabled: () => true });
    await expect(read(valid)).rejects.toThrow();
    await expect(read(valid)).rejects.toThrow();
    expect(await read(valid)).toEqual(markdown);
    expect(remote.requests).toEqual(Array(3).fill(baseUrl + "blockbench-use/SKILL.md"));
  });

  test("oversized downloads are rejected before caching", async () => {
    const remote = cdn(new Response(new Uint8Array(valid.size + 1)), new Response(markdown));
    const read = createSkillLoader({ baseUrl, fetch: remote.fetch });
    await expect(read(valid)).rejects.toThrow("exceeds the advertised size");
    expect(await read(valid)).toEqual(markdown);
    expect(await read(valid)).toEqual(markdown);
    expect(remote.requests).toHaveLength(2);
  });

  test("paths cannot leave a skill directory", async () => {
    const remote = cdn();
    const accessed: string[] = [];
    const read = createSkillLoader({
      baseUrl, fetch: remote.fetch,
      readLocal: async path => { accessed.push(path); return undefined; },
    });
    for (const path of ["a/../b", "a/%2e%2e/b", "a/%2fetc", "a/b%5cc"]) {
      await expect(read(entry(markdown, path))).rejects.toThrow("Invalid skill file path");
    }
    expect(accessed).toEqual([]);
    expect(remote.requests).toEqual([]);
  });
});
