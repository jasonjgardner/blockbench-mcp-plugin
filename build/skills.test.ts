import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSkills, withTemporaryRepository } from "./skills";

test("catalog generation uses committed bytes and refuses symlinks", async () => {
  await withTemporaryRepository(async root => {
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.org",
      "-c", "commit.gpgSign=false", "commit", "-qm", "test");
    git("init", "-q");
    const folder = join(root, "skills", "blockbench-example");
    await mkdir(folder, { recursive: true });
    const body = "---\nname: blockbench-example\ndescription: Example skill\n---\n# Example\n";
    await writeFile(join(folder, "SKILL.md"), body);
    git("add", "skills");
    commit();
    const first = git("rev-parse", "HEAD");
    await writeFile(join(folder, "SKILL.md"), "unpublished edits");
    await writeFile(join(folder, "scratch.txt"), "untracked data");
    const { entries } = await readSkills(root, first);
    expect(entries[0].resources).toEqual([{
      uri: "skill://blockbench/blockbench-example/SKILL.md", size: body.length,
      digest: "sha256:" + new Bun.CryptoHasher("sha256").update(body).digest("hex"),
    }]);
    // Create a tracked link without requiring symlink privileges on Windows.
    const oid = git("rev-parse", "HEAD:skills/blockbench-example/SKILL.md");
    git("update-index", "--add", "--cacheinfo", `120000,${oid},skills/blockbench-example/link`);
    commit();
    await expect(readSkills(root, "HEAD")).rejects.toThrow("Unsupported skill entry");
    expect((await readSkills(root, first)).entries).toEqual(entries);
  });
});
