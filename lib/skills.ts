import { ProtocolError, ProtocolErrorCode, type McpServer, type Resource } from "@modelcontextprotocol/server";
import { SkillsExtension, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import bundled from "@/skills/catalog.json";

const entries: Skill[] = bundled.entries;
const files = new Map(Object.entries(bundled.files));
const directories = new Map<string, Map<string, Resource>>();
const pageSize = 100;

for (const [uri, file] of files) {
  const parts = uri.slice("skill://".length).split("/");
  for (let index = 1; index < parts.length; index++) {
    const parent = `skill://${parts.slice(0, index).join("/")}`;
    const child = `skill://${parts.slice(0, index + 1).join("/")}`;
    let children = directories.get(parent);
    if (!children) {
      children = new Map();
      directories.set(parent, children);
    }
    children.set(child, {
      uri: child,
      name: decodeURIComponent(parts[index]),
      mimeType: index === parts.length - 1 ? file.mimeType : "inode/directory",
    });
  }
}

function page<T>(items: readonly T[], scope: string, cursor?: string): { items: T[]; nextCursor?: string } {
  let offset = 0;
  if (cursor !== undefined) {
    const prefix = `${scope}:`;
    if (!cursor.startsWith(prefix) || !/^\d+$/.test(cursor.slice(prefix.length))) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid skills pagination cursor.");
    }
    offset = Number(cursor.slice(prefix.length));
    if (!Number.isSafeInteger(offset) || offset <= 0 || offset >= items.length || offset % pageSize !== 0) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Expired or invalid skills pagination cursor.");
    }
  }
  const end = offset + pageSize;
  return { items: items.slice(offset, end), ...(end < items.length ? { nextCursor: `${scope}:${end}` } : {}) };
}

const source: SkillSource = {
  async list({ cursor }) {
    const result = page(entries, "skills", cursor);
    return { skills: result.items, nextCursor: result.nextCursor };
  },
  async get(uri) {
    return entries.find(entry => entry.uri === uri);
  },
  async read(uri) {
    const file = files.get(uri);
    if (!file) return undefined;
    const bytes = Buffer.from(file.blob, "base64");
    if (file.mimeType.startsWith("text/") || file.mimeType === "application/json" || file.mimeType === "image/svg+xml") {
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), mimeType: file.mimeType };
    }
    return { bytes, mimeType: file.mimeType };
  },
  async readDirectory(uri, { cursor }) {
    const children = directories.get(uri);
    if (!children) return undefined;
    const result = page([...children.values()].sort((a, b) => a.uri.localeCompare(b.uri)), uri, cursor);
    return { resources: result.items, nextCursor: result.nextCursor };
  },
  async listResources() {
    return entries.map(entry => ({
      uri: entry.uri,
      name: entry.frontmatter.name,
      description: entry.frontmatter.description,
      mimeType: "text/markdown",
    }));
  },
};

const extension = new SkillsExtension({ source, strict: true, cacheHint: { ttlMs: 300_000, cacheScope: "public" } });

/** The same immutable snapshot serves desktop sessions, modern requests, and headless stdio. */
export function registerSkills(server: McpServer): void {
  extension.attach(server);
}
