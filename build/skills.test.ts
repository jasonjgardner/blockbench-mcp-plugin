import { $ } from "bun";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { readSkills, withTemporaryRepository } from "./skills";

test("catalog generation uses committed bytes and refuses symlinks", async () => {
  await withTemporaryRepository(async root => {
    const git = async (...args: string[]): Promise<string> => (await $`git -C ${root} ${args}`.text()).trim();
    const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.org",
      "-c", "commit.gpgSign=false", "commit", "-qm", "test");
    await git("init", "-q");
    await expect(readSkills(root, "missing-revision")).rejects.toThrow("git ls-tree failed");
    const folder = join(root, "skills", "blockbench-example");
    const body = "---\nname: blockbench-example\ndescription: Example skill\n---\n# Example\n";
    const binary = new Uint8Array([0, 255, 128, 13, 10, 0]);
    await Bun.write(join(folder, "SKILL.md"), body);
    await Bun.write(join(folder, "assets", "sample.bin"), binary);
    await git("add", "skills");
    await commit();
    const first = await git("rev-parse", "HEAD");
    await Bun.write(join(folder, "SKILL.md"), "unpublished edits");
    await Bun.write(join(folder, "scratch.txt"), "untracked data");
    const { entries, blobs } = await readSkills(root, first);
    const digest = Bun.SHA256.hash(binary, "hex");
    expect(blobs.get(digest)).toEqual(binary);
    expect(entries[0].resources).toHaveLength(2);
    expect(entries[0].resources).toContainEqual({
      uri: "skill://blockbench/blockbench-example/SKILL.md", size: body.length,
      digest: "sha256:" + Bun.SHA256.hash(body, "hex"),
    });
    expect(entries[0].resources).toContainEqual({
      uri: "skill://blockbench/blockbench-example/assets/sample.bin", size: binary.length, digest: "sha256:" + digest,
    });
    // Create a tracked link without requiring symlink privileges on Windows.
    const oid = await git("rev-parse", "HEAD:skills/blockbench-example/SKILL.md");
    await git("update-index", "--add", "--cacheinfo", `120000,${oid},skills/blockbench-example/link`);
    await commit();
    await expect(readSkills(root, "HEAD")).rejects.toThrow("Unsupported skill entry");
    expect((await readSkills(root, first)).entries).toEqual(entries);
  });
});
