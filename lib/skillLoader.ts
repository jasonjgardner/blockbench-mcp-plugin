import type { SkillResourceEntry } from "@modelcontextprotocol/server/ext/skills";
import { isAbsoluteLocalPath } from "@/lib/local-files";
import { skillBaseUri, skillCacheRoot } from "@/lib/skillSource";
import catalog from "@/skills/catalog.json";

interface SkillLoaderOptions {
  source: { repository: string; revision: string };
  readLocal?: (path: string, cacheRoot: string) => Promise<Uint8Array | undefined>;
  cdnEnabled?: () => boolean;
  fetch?: typeof globalThis.fetch;
}

class SkillSizeError extends Error {}

/** Limit decompressed data to the size promised by the manifest, even on chunked responses. */
async function download(url: string, size: number, request: typeof globalThis.fetch): Promise<Uint8Array> {
  const response = await request(url, {
    signal: AbortSignal.timeout(10_000), credentials: "omit", redirect: "error",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Skill download from ${new URL(url).hostname} failed (HTTP ${response.status}).`);
  }
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > size) {
      await reader.cancel().catch(() => {});
      throw new SkillSizeError("Skill download exceeds the advertised size.");
    }
    bytes.set(value, offset);
    offset += value.byteLength;
  }
  return bytes.subarray(0, offset);
}

/** Only pass entries from the build-time catalog, never raw client-supplied URIs. */
export function createSkillLoader(options: SkillLoaderOptions) {
  // The standalone skills are versioned independently from the plugin.
  const { source } = options;
  const cacheRoot = skillCacheRoot(source);
  const cdnBase = `https://cdn.jsdelivr.net/gh/${source.repository}@${source.revision}/skills/`;
  const githubBase = `https://raw.githubusercontent.com/${source.repository}/${source.revision}/skills/`;
  const cache = new Map<string, Promise<Uint8Array>>();

  async function load(file: SkillResourceEntry): Promise<Uint8Array> {
    const segments = file.uri.slice(skillBaseUri.length).split("/").map(decodeURIComponent);
    if (!file.uri.startsWith(skillBaseUri) || segments.length < 2 ||
        segments.some(s => !s || s === "." || s === ".." || /[\\/:\0]/.test(s))) {
      throw new Error("Invalid skill file path.");
    }
    if (!/^sha256:[a-f0-9]{64}$/.test(file.digest)) throw new Error("Invalid skill digest.");
    let bytes = await options.readLocal?.(file.digest.slice(7), cacheRoot);
    if (!bytes) {
      if (options.cdnEnabled?.() === false) throw new Error("Skill file unavailable locally and Skill CDN disabled.");
      const path = segments.map(encodeURIComponent).join("/");
      const request = options.fetch ?? globalThis.fetch;
      try {
        bytes = await download(cdnBase + path, file.size, request);
      } catch (error) {
        // Retry delivery failures once. Never retry an integrity failure or bypass a settings change.
        if (error instanceof SkillSizeError || options.cdnEnabled?.() === false) throw error;
        bytes = await download(githubBase + path, file.size, request);
      }
    }
    if (bytes.byteLength !== file.size) throw new Error(`Size mismatch for ${file.uri}.`);
    const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    if (`sha256:${digest}` !== file.digest) throw new Error(`Digest mismatch for ${file.uri}.`);
    return bytes;
  }

  // Share successful reads across sessions. A transient failure must not poison later reads.
  return (file: SkillResourceEntry): Promise<Uint8Array> => {
    const key = file.uri + "|" + file.digest + "|" + file.size;
    const cached = cache.get(key);
    if (cached) return cached;
    const pending = load(file).catch(error => {
      cache.delete(key);
      throw error;
    });
    cache.set(key, pending);
    return pending;
  };
}

/** Resolve from the installed package, independent of the client's working directory or model roots. */
async function readLocal(path: string, cacheRoot: string): Promise<Uint8Array | undefined> {
  if (typeof Bun !== "undefined") {
    // Source lives in lib/. The standalone build lives in dist/headless/.
    const root = /[\\/]dist[\\/]headless$/.test(import.meta.dir) ? "../.." : "..";
    const file = Bun.file(`${import.meta.dir}/${root}/${cacheRoot}/${path}`);
    return await file.exists() ? new Uint8Array(await file.arrayBuffer()) : undefined;
  }
  const plugin = typeof Plugins !== "undefined" ? Plugins.registered?.mcp : undefined;
  if (plugin?.source !== "file" || !plugin.path || !isAbsoluteLocalPath(plugin.path)) return undefined;
  const paths = requireNativeModule("path");
  const dir = paths.dirname(plugin.path);
  const scope = paths.resolve(dir, paths.basename(dir) === "dist" ? ".." : ".", cacheRoot);
  const options = { scope, optional: true, show_permission_dialog: false };
  const fs = requireNativeModule("fs", options);
  if (!fs) return undefined;
  try {
    return await fs.promises.readFile(paths.join(scope, path));
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

export const loadSkillFile = createSkillLoader({
  source: catalog.source,
  readLocal,
  cdnEnabled: () => typeof Settings === "undefined" || Settings.get("mcp_skill_cdn_enabled") !== false,
});
