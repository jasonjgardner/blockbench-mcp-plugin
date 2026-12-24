import { copyFile, lstat, mkdir, readdir, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { Skill } from "@modelcontextprotocol/server/ext/skills";

const root = resolve(import.meta.dir, "..", "skills");
const generated = join(root, "catalog.json");
const excluded = new Set(["node_modules", "__pycache__", ".git", ".DS_Store", "catalog.json"]);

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
  const sourceRoot = await realpath(source);
  await mkdir(root, { recursive: true });
  // The stale-file cleanup below must never unlink the input of a pending copy.
  const fromRoot = relative(await realpath(root), sourceRoot);
  if (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`)) {
    throw new Error("The source must be outside the destination skills directory.");
  }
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

/** Ship only discovery metadata. The SDK hashes the original file bytes before any decoding. */
async function generate(): Promise<void> {
  const entries: Skill[] = [];
  let fileCount = 0;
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
    fileCount += Object.keys(bytes).length;
  }
  if (!entries.length) throw new Error("The vendored skills catalog is empty.");
  entries.sort((a, b) => a.uri.localeCompare(b.uri));
  await Bun.write(generated, `${JSON.stringify({ entries }, null, 2)}\n`);
  console.log(`Indexed ${entries.length} skills and ${fileCount} files.`);
}

const sourceIndex = Bun.argv.indexOf("--source");
if (sourceIndex !== -1) {
  const source = Bun.argv[sourceIndex + 1];
  if (!source || source.startsWith("--")) throw new Error("Pass --source <skills-directory>.");
  await refresh(source);
}
await generate();
