import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { hasSkillCache } from "@/tests/helpers/skill-cache";
import catalog from "@/skills/catalog.json";

/** Starts the real stdio server, with the OS temp directory pointed at `temp`. */
async function startServer(root: string, temp: string, modern = false): Promise<Client> {
  const client = new Client({ name: "cli-test", version: "1.0.0" }, modern ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {});
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["run", join(import.meta.dir, "index.ts"), "--root", root],
    env: { TMPDIR: temp, TEMP: temp, TMP: temp },
    stderr: "ignore",
  });
  await client.connect(transport);
  return client;
}

const firstText = (result: CallToolResult): string => (result.content[0]?.type === "text" ? result.content[0].text : "");

describe("headless CLI", () => {
  let root = "";
  let temp = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "bb-headless-cli-"));
    temp = await mkdtemp(join(tmpdir(), "bb-headless-cli-temp-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  });

  test.each([
    ["--web-url-max", "0"],
    ["--web-url-inline-max", "invalid"],
    ["--web-app-url", "file:///tmp/"],
  ])("rejects invalid %s before announcing readiness or receiving MCP traffic", (flag, value) => {
    const result = Bun.spawnSync([process.execPath, "run", join(import.meta.dir, "index.ts"), "--root", root, flag, value], {
      stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 5_000,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(flag);
    expect(result.stderr.toString()).not.toContain(" ready.");
    expect(result.stdout.length).toBe(0);
  });

  test("modern stdio publishes verified skills and preserves per-request AI attribution", async () => {
    const client = await startServer(root, temp, true);
    try {
      expect(client.getProtocolEra()).toBe("modern");
      const skills = new SkillsClient(client);
      expect((await skills.list()).skills).toHaveLength(catalog.entries.length);
      const entry = await skills.get("skill://blockbench/blockbench-modeling/SKILL.md");
      if (hasSkillCache) expect((await skills.read(entry.skill)).verified).toBe(true);
      await client.callTool({ name: "bbmodel_create", arguments: { file: "modern.bbmodel" } });
      const model: unknown = await Bun.file(join(root, "modern.bbmodel")).json();
      expect(model).toMatchObject({ ai_used: true, ai_agents: "cli-test" });
    } finally {
      await client.close();
    }
  }, 30_000);

  test("the scratch folder is private and made only when something is written there", async () => {
    // Nothing is created up front, so a server that is stopped, even by a signal, leaves nothing behind.
    const idle = await startServer(root, temp);
    await idle.callTool({ name: "bbmodel_create", arguments: { file: "a.bbmodel" } });
    await idle.callTool({ name: "bbmodel_info", arguments: { file: "a.bbmodel" } });
    expect(await readdir(temp)).toEqual([]);
    await idle.close();

    const writer = await startServer(root, temp);
    const linked = (await writer.callTool({ name: "bbmodel_web_url", arguments: { file: "a.bbmodel", inline_max: 200 } })) as CallToolResult;
    await writer.close();
    const launcher = (JSON.parse(firstText(linked)) as { web_app: { launcher: { path: string } } }).web_app.launcher.path;
    const scratch = dirname(dirname(launcher));
    expect(dirname(scratch)).toBe(temp);
    // A random name: another user cannot create or link the folder in a shared /tmp first.
    expect(basename(scratch)).toMatch(/^blockbench-mcp-headless-[0-9a-f-]{36}$/);
    if (process.platform !== "win32") expect((await stat(scratch)).mode & 0o777).toBe(0o700);
    expect(await readdir(temp)).toEqual([basename(scratch)]);
  }, 30_000);
});
