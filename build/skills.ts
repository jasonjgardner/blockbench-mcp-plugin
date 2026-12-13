import { copyFile, lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { Skill } from "@modelcontextprotocol/server/ext/skills";

const root = resolve(import.meta.dir, "..", "skills");
const generated = join(root, "catalog.json");
const excluded = new Set(["__pycache__", ".git", ".DS_Store", "catalog.json"]);

async function filesIn(directory: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (excluded.has(entry.name) || entry.name.endsWith(".pyc")) continue;
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Skills must not contain symlinks: ${path}`);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await filesIn(path, relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`Unsupported skill file: ${path}`);
  }
  return files;
}

function declaredName(text: string, path: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!frontmatter) throw new Error(`Missing skill frontmatter: ${path}`);
  const parsed: unknown = Bun.YAML.parse(frontmatter[1]);
  if (typeof parsed !== "object" || parsed === null || !("name" in parsed) || typeof parsed.name !== "string") {
    throw new Error(`Missing skill name: ${path}`);
  }
  return parsed.name;
}

/** Explicitly refresh the vendored snapshot; never depend on the source checkout at runtime. */
async function refresh(source: string): Promise<void> {
  const sourceRoot = resolve(source);
  if (sourceRoot === root) throw new Error("The source must be a separate skills directory.");
  const copied = new Set<string>();
  const pending: Array<{ source: string; destination: string }> = [];
  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sourceDirectory = join(sourceRoot, entry.name);
    const skillFile = join(sourceDirectory, "SKILL.md");
    if (!(await Bun.file(skillFile).exists())) continue;
    if ((await lstat(skillFile)).isSymbolicLink()) throw new Error(`Symlink skill: ${skillFile}`);
    const name = declaredName(await Bun.file(skillFile).text(), skillFile);
    for (const file of await filesIn(sourceDirectory)) {
      const destination = `${name}/${file}`;
      if (copied.has(destination)) throw new Error(`Duplicate skill destination: ${destination}`);
      copied.add(destination);
      pending.push({ source: join(sourceDirectory, ...file.split("/")), destination });
    }
  }
  if (pending.length === 0) throw new Error(`No skills found in ${sourceRoot}`);
  // Validate the entire source before replacing any snapshot bytes.
  for (const name of new Set([...copied].map(path => path.split("/")[0]))) {
    const files: Record<string, Uint8Array> = {};
    for (const file of pending.filter(file => file.destination.startsWith(`${name}/`))) {
      files[file.destination.slice(name.length + 1)] = new Uint8Array(await Bun.file(file.source).arrayBuffer());
    }
    await skillEntry(name, files);
  }
  await mkdir(root, { recursive: true });
  for (const file of await filesIn(root)) {
    if (file === "README.md" || copied.has(file)) continue;
    await unlink(join(root, ...file.split("/")));
  }
  for (const file of pending) {
    const destination = join(root, ...file.destination.split("/"));
    await mkdir(resolve(destination, ".."), { recursive: true });
    await copyFile(file.source, destination);
  }
}

/** Generate a complete byte-preserving, portable payload using the SDK's skill-format validation. */
async function generate(): Promise<void> {
  const entries: Skill[] = [];
  const files: Record<string, { blob: string; mimeType: string }> = {};
  for (const directory of await readdir(root, { withFileTypes: true })) {
    if (!directory.isDirectory()) continue;
    const skillRoot = join(root, directory.name);
    if (!(await Bun.file(join(skillRoot, "SKILL.md")).exists())) continue;
    const bytes: Record<string, Uint8Array> = {};
    for (const file of await filesIn(skillRoot)) {
      bytes[file] = new Uint8Array(await Bun.file(join(skillRoot, ...file.split("/"))).arrayBuffer());
    }
    const entry = await skillEntry(directory.name, bytes);
    entries.push(entry);
    for (const [path, content] of Object.entries(bytes)) {
      const uri = `skill://${directory.name}/${path.split("/").map(encodeURIComponent).join("/")}`;
      const extension = path.split(".").at(-1)?.toLowerCase();
      const mimeType = extension === "md" ? "text/markdown"
        : extension === "json" ? "application/json"
        : extension === "png" ? "image/png"
        : extension === "jpg" || extension === "jpeg" ? "image/jpeg"
        : extension === "svg" ? "image/svg+xml"
        : extension === "pdf" ? "application/pdf"
        : extension === "zip" ? "application/zip"
        : "text/plain";
      files[uri] = { blob: Buffer.from(content).toString("base64"), mimeType };
    }
  }
  if (!entries.length) throw new Error("The vendored skills catalog is empty.");
  entries.sort((a, b) => a.uri.localeCompare(b.uri));
  await Bun.write(generated, `${JSON.stringify({ entries, files }, null, 2)}\n`);
  console.log(`Bundled ${entries.length} skills and ${Object.keys(files).length} files.`);
}

const sourceIndex = Bun.argv.indexOf("--source");
if (sourceIndex !== -1) {
  const source = Bun.argv[sourceIndex + 1];
  if (!source || source.startsWith("--")) throw new Error("Pass --source <skills-directory>.");
  await refresh(source);
}
await generate();
