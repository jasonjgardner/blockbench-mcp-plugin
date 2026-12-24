import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { SkillSchema } from "@modelcontextprotocol/core/ext/skills";
import { skillEntry, type Skill } from "@modelcontextprotocol/server/ext/skills";
import { skillBaseUri, skillRepository, skillCacheRoot } from "../lib/skillSource";
import catalog from "../skills/catalog.json";

const root = resolve(import.meta.dir, "..");
const generated = join(root, "skills/catalog.json");

function git(repository: string, ...args: string[]): Buffer {
  return execFileSync("git", ["-C", repository, ...args], { maxBuffer: 16 * 1024 * 1024 });
}

/** Git creates read-only objects which Bun cannot unlink directly on Windows. */
export async function withTemporaryRepository<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "bb-skills-"));
  try {
    return await run(dir);
  } finally {
    if (process.platform === "win32") {
      for await (const file of new Bun.Glob("**/*").scan({ cwd: dir, dot: true, onlyFiles: true })) {
        await chmod(join(dir, file), 0o600);
      }
    }
    await rm(dir, { recursive: true, force: true });
  }
}

/** Read only tracked blobs. Git checkout filters, untracked scripts and local edits cannot alter the digests. */
export async function readSkills(repository: string, revision: string) {
  const groups = new Map<string, Record<string, Uint8Array>>();
  const blobs = new Map<string, Uint8Array>();
  const tree = git(repository, "ls-tree", "-rz", revision, "--", "skills/").toString("utf8");
  for (const record of tree.split("\0")) {
    if (!record) continue;
    const [header, path, extra] = record.split("\t");
    const [mode, type, oid] = header.split(" ");
    if (path === "skills/README.md") continue;
    if (type !== "blob" || !["100644", "100755"].includes(mode) || extra !== undefined) {
      throw new Error(`Unsupported skill entry: ${record}`);
    }
    const [, name, ...parts] = path.split("/");
    if (!/^blockbench-[a-z0-9-]+$/.test(name) || !parts.length ||
        parts.some(part => !part || /[\\:\x00-\x1f]/.test(part) || [".", "..", "node_modules", "__pycache__"].includes(part))) {
      throw new Error(`Invalid skill path: ${path}`);
    }
    const bytes = new Uint8Array(git(repository, "cat-file", "blob", oid));
    const files = groups.get(name) ?? Object.create(null);
    files[parts.join("/")] = bytes;
    groups.set(name, files);
    blobs.set(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), bytes);
  }
  if (!groups.size) throw new Error("No upstream skills found.");
  const entries: Skill[] = [];
  for (const [name, files] of groups) {
    const entry = await skillEntry(name, files, { baseUri: skillBaseUri });
    if (entry.frontmatter.name !== name) throw new Error(`Skill name mismatch in ${name}`);
    entries.push(entry);
  }
  return { entries: entries.sort((a, b) => a.uri.localeCompare(b.uri)), blobs };
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    args: Bun.argv.slice(2), options: { source: { type: "string" } }, allowPositionals: true,
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["check", "sync", "cache"].includes(command)) {
    throw new Error("Usage: bun run build/skills.ts check|sync|cache [--source <project checkout>]");
  }
  const checkout = values.source && resolve(values.source);
  if (command === "sync") {
    if (!checkout) throw new Error("Pass --source <blockbench-mcp-project checkout>.");
    // Pin the last commit touching a skill, ignoring unrelated sample-project changes.
    const revision = git(checkout, "log", "-1", "--format=%H", "HEAD", "--", "skills/*/*").toString().trim();
    const source = { repository: skillRepository, revision };
    skillCacheRoot(source);
    const { entries } = await readSkills(checkout, revision);
    await writeFile(generated, JSON.stringify({ source, entries }, null, 2) + "\n");
    console.log(`Indexed ${entries.length} skills at ${revision}.`);
    return;
  }

  const cache = join(root, skillCacheRoot(catalog.source));
  if (!catalog.entries.length) throw new Error("Empty skill catalog.");
  for (const entry of catalog.entries) SkillSchema.parse(entry);
  if (command === "check" && !checkout) return; // Normal builds are offline.

  // A bare temporary repository keeps upstream code out of test and module discovery.
  const { entries, blobs } = checkout
    ? await readSkills(checkout, "HEAD")
    : await withTemporaryRepository(async temporary => {
      git(temporary, "init", "--bare", "--quiet");
      git(temporary, "fetch", "--quiet", "--no-tags", "--depth=1",
        `https://github.com/${skillRepository}.git`, catalog.source.revision);
      return readSkills(temporary, catalog.source.revision);
    });
  if (!isDeepStrictEqual(entries, catalog.entries)) throw new Error("Upstream files do not match the pinned catalog.");
  if (command === "cache") {
    await mkdir(cache, { recursive: true });
    // Only digest names, never executable names or upstream paths.
    for (const [digest, bytes] of blobs) await writeFile(join(cache, digest), bytes);
  }
  console.log(`Verified ${entries.length} skills from ${skillRepository}.`);
}

if (import.meta.main) await main();
