import { afterEach, beforeEach, expect, test } from "bun:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { createTool, getAllToolDefinitions, refreshToolAvailability, registerToolsOnServer, removeTool, setToolsTurnedOn, tools, withToolCategory } from "@/lib/factories";
import { clearToolToggles, loadToolToggles } from "@/lib/tool-toggles";
import { createServer } from "@/server/server";
import { useGlobals } from "@/tests/helpers/globals";
import { groupTools } from "@/ui/toolManagerDialog";

const KEY = "bbmcp_disabled_tools";
const NAMES = ["toggle_a", "toggle_b", "toggle_c"];
const storage = new Map<string, string>();
let storageFull = false;

useGlobals(() => ({
  Condition: (condition: () => boolean) => condition(),
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, text: string) => {
      if (storageFull) throw new Error("QuotaExceededError");
      storage.set(key, text);
    },
    removeItem: (key: string) => storage.delete(key),
  },
}));

function addTool(name: string, options: { condition?: () => boolean; plugin?: string } = {}): void {
  createTool(name, { description: `Runs ${name}.`, parameters: z.object({}), ...options, execute: async () => "done" });
}

beforeEach(() => {
  withToolCategory("Letters", () => {
    addTool("toggle_b");
    addTool("toggle_a");
  });
});

afterEach(() => {
  storageFull = false;
  clearToolToggles();
  NAMES.forEach(removeTool);
  storage.clear();
});

test("a turned-off tool leaves tools/list, notifies the client, refuses calls, and can come back", async () => {
  const server = createServer();
  registerToolsOnServer(server);
  let changes = 0;
  const client = new Client({ name: "toggle-test", version: "1.0.0" }, {
    listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => { changes++; } } },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const listed = async (): Promise<string[]> => (await client.listTools()).tools.map(tool => tool.name).filter(name => NAMES.includes(name)).sort();

  expect(await listed()).toEqual(["toggle_a", "toggle_b"]);
  setToolsTurnedOn(["toggle_a"], false);
  await Bun.sleep(20);
  expect(await listed()).toEqual(["toggle_b"]);
  expect(changes).toBeGreaterThan(0);
  const refused = await client.callTool({ name: "toggle_a", arguments: {} }).then(result => result.isError === true, () => true);
  expect(refused).toBe(true);
  await expect(getAllToolDefinitions().toggle_a!.execute({})).rejects.toThrow("turned off by the user");

  setToolsTurnedOn(["toggle_a"], true);
  expect(await listed()).toEqual(["toggle_a", "toggle_b"]);
  await client.close();
  await server.close();
});

test("choices survive a restart and apply to tools registered later", () => {
  setToolsTurnedOn(["toggle_c", "toggle_a"], false);
  expect(storage.get(KEY)).toBe('["toggle_a","toggle_c"]');
  loadToolToggles();
  refreshToolAvailability();
  addTool("toggle_c", { plugin: "late_plugin" });
  expect(tools.toggle_a).toMatchObject({ turnedOff: true, enabled: false });
  expect(tools.toggle_b).toMatchObject({ turnedOff: false, enabled: true });
  expect(tools.toggle_c).toMatchObject({ turnedOff: true, enabled: false, category: "late_plugin" });
});

test("turning a tool on does not override its Blockbench condition", () => {
  addTool("toggle_c", { condition: () => false });
  setToolsTurnedOn(["toggle_c"], false);
  setToolsTurnedOn(["toggle_c"], true);
  expect(tools.toggle_c).toMatchObject({ turnedOff: false, enabled: false });
});

test("a choice that cannot be saved is reported and still applies for the session", () => {
  storageFull = true;
  expect(setToolsTurnedOn(["toggle_a"], false)).toBe(false);
  expect(tools.toggle_a).toMatchObject({ turnedOff: true, enabled: false });
  storageFull = false;
  expect(setToolsTurnedOn(["toggle_b"], false)).toBe(true);
  expect(storage.get(KEY)).toBe('["toggle_a","toggle_b"]');
});

test("malformed storage leaves every tool on", () => {
  for (const text of ["{", '{"toggle_a":true}', "[1,null]"]) {
    storage.set(KEY, text);
    loadToolToggles();
    refreshToolAvailability();
    expect(tools.toggle_a!.enabled).toBe(true);
  }
});

test("tools are grouped by the category they registered under, and search matches names and categories", () => {
  addTool("toggle_c", { plugin: "demo_plugin" });
  setToolsTurnedOn(["toggle_a"], false);
  const list = NAMES.map(name => tools[name]!);
  const summary = (search?: string) => groupTools(list, search).map(group => [group.category, group.tools.map(tool => tool.name), group.on]);
  expect(summary()).toEqual([["demo_plugin", ["toggle_c"], 1], ["Letters", ["toggle_a", "toggle_b"], 1]]);
  expect(summary("toggle_b")).toEqual([["Letters", ["toggle_b"], 1]]);
  expect(summary("letters")).toEqual([["Letters", ["toggle_a", "toggle_b"], 1]]);
  expect(summary("nothing")).toEqual([]);
});
