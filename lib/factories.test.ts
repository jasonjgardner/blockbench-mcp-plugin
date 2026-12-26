import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { ProgressNotification } from "@modelcontextprotocol/client";
import { z } from "zod";
import {
  createTool,
  createPrompt,
  getAllToolDefinitions,
  getAllPromptDefinitions,
  onRegistryChanged,
  prompts,
  registerPromptsOnServer,
  registerToolsOnServer,
  refreshToolAvailability,
  tools,
} from "@/lib/factories";
import { createServer, getServer, setServer } from "@/server/server";
import { createTextureParameters } from "@/server/tools/texture";
import { registerLegacyPrompts } from "@/server/prompts";
import { registerModeTools } from "@/server/tools/modes";
import { installGlobals } from "@/tests/helpers/globals";

type RegistrationMode = "initial" | "session";

/** Fields the transform test's object schema hands to its object-level transform. */
interface ITransformFields {
  label: string;
  count: number;
}

const originalServer = getServer();
const originalCondition = Object.getOwnPropertyDescriptor(globalThis, "Condition");
let clients: Client[] = [];
let servers: ReturnType<typeof createServer>[] = [];

beforeEach(() => {
  Object.keys(tools).forEach((name) => delete tools[name]);
  const definitions = getAllToolDefinitions();
  Object.keys(definitions).forEach((name) => delete definitions[name]);
  Object.keys(prompts).forEach(name => delete prompts[name]);
  Object.keys(getAllPromptDefinitions()).forEach(name => delete getAllPromptDefinitions()[name]);
  const server = createServer();
  servers = [server];
  setServer(server);
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await Promise.all(servers.map((server) => server.close()));
  clients = [];
  servers = [];
  Object.keys(tools).forEach((name) => delete tools[name]);
  const definitions = getAllToolDefinitions();
  Object.keys(definitions).forEach((name) => delete definitions[name]);
  Object.keys(prompts).forEach(name => delete prompts[name]);
  Object.keys(getAllPromptDefinitions()).forEach(name => delete getAllPromptDefinitions()[name]);
  setServer(originalServer);
  if (originalCondition) {
    Object.defineProperty(globalThis, "Condition", originalCondition);
    return;
  }
  Reflect.deleteProperty(globalThis, "Condition");
});

async function connectClient(mode: RegistrationMode): Promise<Client> {
  const server = mode === "initial" ? getServer() : createServer();
  if (mode === "session") {
    servers.push(server);
    registerToolsOnServer(server);
    registerPromptsOnServer(server);
  }

  const client = new Client({ name: "factory-regression-test", version: "1.0.0" });
  clients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

test("registry listeners see one complete snapshot per availability change", () => {
  installGlobals({ Condition: (condition: () => boolean) => condition() });
  let selected = "";
  for (const name of ["first", "second"]) {
    createTool(name, {
      description: "Requires selection.", parameters: z.object({}),
      condition: () => selected === name,
      execute: async () => "done",
    });
  }
  const snapshots: string[][] = [];
  const unsubscribe = onRegistryChanged(change => {
    if (change === "tools") snapshots.push(Object.keys(tools).filter(name => tools[name].enabled));
  });
  try {
    selected = "first";
    refreshToolAvailability();
    expect(snapshots).toEqual([["first"]]);
    selected = "second";
    refreshToolAvailability();
    expect(snapshots).toEqual([["first"], ["second"]]);
    refreshToolAvailability();
    expect(snapshots).toHaveLength(2);
  } finally {
    unsubscribe();
  }
});

describe.each<RegistrationMode>(["initial", "session"])("%s registration", (mode) => {
  test.each([false, true])("legacy prompts direct clients to listed skills (Hytale enabled: %p)", async enabled => {
    const restore = installGlobals({ Plugins: { installed: [{ id: "hytale_plugin", disabled: !enabled }] } });
    try {
      registerLegacyPrompts();
      const client = await connectClient(mode);
      const { resources } = await client.listResources();
      const listed = new Set(resources.map(resource => resource.uri));
      const names = ["blockbench_native_apis", "blockbench_code_eval_safety", "model_creation_strategy"];
      if (enabled) names.push("hytale_model_creation", "hytale_animation_workflow", "hytale_attachments");
      const listing = (await client.listPrompts()).prompts;
      expect(listing.map(prompt => prompt.name).sort()).toEqual(names.sort());
      for (const prompt of listing) {
        expect(prompt.description).toStartWith("Deprecated.");
        const result = await client.getPrompt({ name: prompt.name, arguments: {} });
        const { content } = result.messages[0];
        if (content.type !== "text") throw new Error("Expected migration instructions");
        const uris = content.text.match(/skill:\/\/\S+\/SKILL\.md/g) ?? [];
        expect(uris.length).toBeGreaterThan(0);
        for (const uri of uris) expect(listed.has(uri)).toBe(true);
      }

      const name = "model_creation_strategy";
      const model = await client.getPrompt({ name, arguments: { format: "bedrock", approach: "import" } });
      expect(model.messages[0].content).toMatchObject({ text: expect.stringContaining("format: bedrock\napproach: import") });
      await expect(client.getPrompt({ name, arguments: { format: "unsupported" } })).rejects.toThrow();
    } finally {
      restore();
    }
  });

  test("registers typed prompt arguments and SDK prompt results", async () => {
    const argsSchema = z.object({ name: z.string().describe("Name to greet.") });
    createPrompt("greeting", {
      description: "Greet a name.",
      argsSchema,
      generate: ({ name }) => ({ messages: [{ role: "user", content: { type: "text", text: `Hello ${name}` } }] }),
    });
    const client = await connectClient(mode);
    expect(prompts.greeting?.arguments).toEqual(argsSchema.shape);
    expect((await client.listPrompts()).prompts).toEqual([
      expect.objectContaining({ name: "greeting", arguments: [{ name: "name", description: "Name to greet.", required: true }] }),
    ]);
    expect((await client.getPrompt({ name: "greeting", arguments: { name: "Alex" } })).messages).toEqual([
      { role: "user", content: { type: "text", text: "Hello Alex" } },
    ]);
    await expect(client.getPrompt({ name: "greeting", arguments: {} })).rejects.toThrow();
  });

  test.each([0, "mesh-progress"])("reports progress using token %p only to the calling client", async token => {
    createTool("progress", {
      description: "Report progress.",
      parameters: z.object({}),
      execute: async (_args, context) => {
        context?.reportProgress({ progress: 1, total: 2 });
        await Promise.resolve();
        context?.reportProgress({ progress: 2, total: 2 });
        return "done";
      },
    });
    const client = await connectClient(mode);
    const otherClient = await connectClient("session");
    const progress = mock((_notification: ProgressNotification) => {});
    const otherProgress = mock(() => {});
    client.setNotificationHandler('notifications/progress', progress);
    otherClient.setNotificationHandler(
      'notifications/progress',
      otherProgress,
    );
    const result = await client.callTool(
      { name: "progress", arguments: {}, _meta: { progressToken: token } },
      undefined,
    );
    expect(result.isError).not.toBe(true);
    expect(progress.mock.calls.map(([notification]) => notification.params)).toEqual([
      { progressToken: token, progress: 1, total: 2 },
      { progressToken: token, progress: 2, total: 2 },
    ]);
    expect(otherProgress).not.toHaveBeenCalled();
    expect((await client.callTool({ name: "progress", arguments: {} })).isError).not.toBe(true);
    expect(progress).toHaveBeenCalledTimes(2);
  });

  test("preserves keyword-named properties and literal default data in published schemas", async () => {
    const literal = { definitions: { items: ["keep", "these"] }, additionalItems: 5, $ref: "#/definitions/literal" };
    const parameters = z.object({
      definitions: z.string(),
      additionalItems: z.number(),
      items: z.object({ definitions: z.tuple([z.string(), z.number()]) }),
      additionalProperties: z.object({ additionalItems: z.boolean() }),
      config: z.unknown().default(literal),
      choice: z.literal("#/definitions/not-a-reference"),
    });
    createTool("keyword_properties", { description: "Preserve property names.", parameters, execute: async () => "done" });
    const client = await connectClient(mode);
    const listed = (await client.listTools()).tools[0]?.inputSchema;
    expect(listed).toMatchObject({
      properties: {
        definitions: { type: "string" },
        additionalItems: { type: "number" },
        items: {
          properties: { definitions: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }] } },
          required: ["definitions"],
        },
        additionalProperties: { properties: { additionalItems: { type: "boolean" } } },
        config: { default: literal },
        choice: { const: "#/definitions/not-a-reference" },
      },
      required: ["definitions", "additionalItems", "items", "additionalProperties", "choice"],
    });
    expect((await client.callTool({
      name: "keyword_properties",
      arguments: { definitions: "value", additionalItems: 1, items: { definitions: ["a", 2] }, additionalProperties: { additionalItems: true }, choice: "#/definitions/not-a-reference" },
    })).isError).not.toBe(true);
  });

  test("mode switching enables dependent tools in every connected session", async () => {
    interface IHostMode {
      id: string;
      name: string;
      condition: boolean;
      trigger(): void;
    }
    const host: { selected: IHostMode | false; options: Record<string, IHostMode> } = { selected: false, options: {} };
    ["edit", "animate"].forEach(id => {
      host.options[id] = { id, name: id, condition: true, trigger() { host.selected = this; } };
    });
    host.selected = host.options.edit!;
    const restore = installGlobals({
      Modes: host,
      Condition: (condition: unknown) => typeof condition === "function" ? condition() : condition !== false,
    });
    try {
      registerModeTools();
      createTool("animation_only", {
        description: "Requires Animate.", parameters: z.object({}),
        condition: () => Boolean(host.selected && host.selected.id === "animate"),
        execute: async () => "ready",
      });
      const first = await connectClient(mode);
      const second = await connectClient("session");
      const firstNotification = mock(() => {});
      const secondNotification = mock(() => {});
      first.setNotificationHandler('notifications/tools/list_changed', firstNotification);
      second.setNotificationHandler('notifications/tools/list_changed', secondNotification);
      expect((await first.listTools()).tools.map(tool => tool.name)).toEqual(["list_modes", "set_mode"]);

      const switched = await first.callTool({ name: "set_mode", arguments: { mode_id: "animate" } });
      expect(switched.isError).not.toBe(true);
      expect(switched.structuredContent).toMatchObject({ previous_mode: "edit", current_mode: "animate", changed: true });
      expect((await second.listTools()).tools.map(tool => tool.name)).toContain("animation_only");
      expect(firstNotification).toHaveBeenCalledTimes(1);
      expect(secondNotification).toHaveBeenCalledTimes(1);
      expect((await second.callTool({ name: "animation_only", arguments: {} })).isError).not.toBe(true);

      const repeated = await second.callTool({ name: "set_mode", arguments: { mode_id: "animate" } });
      expect(repeated.structuredContent).toMatchObject({ current_mode: "animate", changed: false });
      expect(firstNotification).toHaveBeenCalledTimes(1);
      await second.callTool({ name: "set_mode", arguments: { mode_id: "edit" } });
      expect((await first.listTools()).tools.map(tool => tool.name)).toEqual(["list_modes", "set_mode"]);
      expect(firstNotification).toHaveBeenCalledTimes(2);
      expect(secondNotification).toHaveBeenCalledTimes(2);
    } finally {
      restore();
    }
  });

  test("updates every session using native conditions and coalesces change notifications", async () => {
    let available = false;
    const condition = { project: true, features: ["meshes"] };
    const evaluate = mock(() => available);
    Object.defineProperty(globalThis, "Condition", { configurable: true, value: evaluate });
    ["conditional_one", "conditional_two"].forEach(name => createTool(name, {
      description: "Requires native editor state.", parameters: z.object({}), condition,
      execute: async () => "done",
    }));
    createTool("manually_disabled", {
      description: "Explicitly disabled.", parameters: z.object({}), condition,
      execute: async () => "must not run",
    }, "stable", false);
    const first = await connectClient(mode);
    const second = await connectClient("session");
    const firstNotification = mock(() => {});
    const secondNotification = mock(() => {});
    first.setNotificationHandler('notifications/tools/list_changed', firstNotification);
    second.setNotificationHandler('notifications/tools/list_changed', secondNotification);
    expect(first.getServerCapabilities()?.tools).toEqual({ listChanged: true });
    expect((await first.listTools()).tools).toEqual([]);
    expect((await second.listTools()).tools).toEqual([]);
    expect(evaluate).toHaveBeenCalledWith(condition);

    available = true;
    refreshToolAvailability();
    expect((await first.listTools()).tools.map(tool => tool.name)).toEqual(["conditional_one", "conditional_two"]);
    expect((await second.listTools()).tools).toHaveLength(2);
    expect(firstNotification).toHaveBeenCalledTimes(1);
    expect(secondNotification).toHaveBeenCalledTimes(1);
    expect(tools.conditional_one?.enabled).toBe(true);
    expect(tools.manually_disabled?.enabled).toBe(false);
    refreshToolAvailability();
    await first.listTools();
    expect(firstNotification).toHaveBeenCalledTimes(1);

    available = false;
    refreshToolAvailability();
    expect((await second.listTools()).tools).toEqual([]);
    expect(firstNotification).toHaveBeenCalledTimes(2);
    expect(secondNotification).toHaveBeenCalledTimes(2);
    await expect(first.callTool({ name: "conditional_one", arguments: {} })).rejects.toMatchObject({ code: -32602 });
  });

  test("rechecks conditions before execution even when a client has a stale enabled list", async () => {
    let available = true;
    Object.defineProperty(globalThis, "Condition", { configurable: true, value: () => available });
    const execute = mock(async () => "must not run");
    createTool("stale_condition", {
      description: "Requires state.", parameters: z.object({}), condition: { project: true }, execute,
    });
    const client = await connectClient(mode);
    expect((await client.listTools()).tools).toHaveLength(1);
    available = false;
    const result = await client.callTool({ name: "stale_condition", arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: expect.stringContaining("unavailable") }]);
    expect(execute).not.toHaveBeenCalled();
  });

  test("preserves embedded resources, resource links, and explicit tool errors", async () => {
    const content = [
      { type: "resource" as const, resource: { uri: "blockbench://project/model.bbmodel", mimeType: "application/json", text: "{}" } },
      { type: "resource_link" as const, uri: "blockbench://project/model.bbmodel", name: "model.bbmodel", mimeType: "application/json" },
    ];
    createTool("resources", {
      description: "Return files.", parameters: z.object({}),
      execute: async () => ({ content, structuredContent: { uri: "blockbench://project/model.bbmodel" } }),
    });
    createTool("failure", {
      description: "Return an execution failure.", parameters: z.object({}),
      execute: async () => ({ content: [{ type: "text", text: "Unable to compile." }], isError: true }),
    });
    const client = await connectClient(mode);
    const result = await client.callTool({ name: "resources", arguments: {} });
    expect(result.content).toEqual(content);
    expect(result.structuredContent).toEqual({ uri: "blockbench://project/model.bbmodel" });
    expect((await client.callTool({ name: "failure", arguments: {} })).isError).toBe(true);
  });

  test("publishes annotations and the refined schema's input fields", async () => {
    const annotations = {
      title: "Create texture",
      destructiveHint: false,
      idempotentHint: false,
      readOnlyHint: false,
      openWorldHint: false,
    };
    createTool("create_texture", {
      description: "Create a texture.",
      annotations,
      parameters: createTextureParameters,
      execute: async () => "created",
    });
    const client = await connectClient(mode);
    const { tools: listedTools } = await client.listTools();

    expect(listedTools).toHaveLength(1);
    expect(listedTools[0]?.annotations).toEqual(annotations);
    expect(listedTools[0]?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        name: { type: "string" },
        width: { type: "number", minimum: 16, maximum: 4096, default: 16 },
        layer_name: { type: "string" },
      },
      required: ["name"],
    });
    expect(getAllToolDefinitions().create_texture?.inputSchema.name?.safeParse("mark").success).toBe(true);
  });

  test("rejects oversized arrays before visiting any items or executing the tool", async () => {
    const visit = mock(() => true);
    const item = z.number().refine(visit);
    const execute = mock(async () => "accepted");
    createTool("arrays", {
      description: "Check limits before validation.",
      parameters: z.object({ vector: z.array(item).length(2), groups: z.record(z.string(), z.array(item)) }),
      execute,
    });
    const client = await connectClient(mode);
    const call = (vector: number[], groups: Record<string, number[]>) =>
      client.callTool({ name: "arrays", arguments: { vector, groups } });

    expect((await call([1, 2, 3], {})).isError).toBe(true);
    expect(visit).not.toHaveBeenCalled();

    const batch = new Array<number>(50_000).fill(1);
    const oversized = await call([1, 2], { a: batch, b: batch });
    expect(oversized.isError).toBe(true);
    expect(oversized.content).toEqual([{ type: "text", text: expect.stringContaining("100,000 total array items") }]);
    expect(visit).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();

    expect((await call([1, 2], { a: [3] })).isError).not.toBe(true);
    expect(visit).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("publishes Copilot-compatible input schemas", async () => {
    const vector = z.array(z.number()).length(3);
    const tuple = z.tuple([z.number(), z.number(), z.number(), z.number()]);
    const heterogeneousTuple = z.tuple([z.string(), z.number(), z.boolean()]);
    const emptyTuple = z.tuple([]);
    const restTuple = z.tuple([z.string()]).rest(z.boolean());
    createTool("copilot_schema", {
      description: "Publish a portable schema.",
      parameters: z.object({
        position: vector,
        rotation: vector,
        interval: z.number().positive(),
        color: tuple,
        settings: heterogeneousTuple,
        empty: emptyTuple,
        rest: restTuple,
        options: z.record(z.string(), z.unknown()),
      }),
      execute: async () => "published",
    });
    const client = await connectClient(mode);
    const inputSchema = (await client.listTools()).tools[0]?.inputSchema;

    expect(inputSchema).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        position: { type: "array", items: { type: "number" } },
        rotation: { type: "array", items: { type: "number" } },
        interval: { type: "number", exclusiveMinimum: 0 },
        color: {
          type: "array",
          minItems: 4,
          maxItems: 4,
          prefixItems: [{ type: "number" }, { type: "number" }, { type: "number" }, { type: "number" }],
        },
        settings: { type: "array", minItems: 3, maxItems: 3, prefixItems: [{ type: "string" }, { type: "number" }, { type: "boolean" }] },
        empty: { type: "array", minItems: 0, maxItems: 0 },
        rest: { type: "array", minItems: 1, prefixItems: [{ type: "string" }], items: { type: "boolean" } },
        options: { type: "object", additionalProperties: true },
      },
    });
    expect(JSON.stringify(inputSchema)).not.toContain("$ref");
    expect(JSON.stringify(inputSchema)).not.toContain('"items":[');
    expect(JSON.stringify(inputSchema)).not.toContain('"anyOf":[]');
    expect(JSON.stringify(inputSchema)).not.toContain('"additionalItems"');
    expect(JSON.stringify(inputSchema)).not.toContain('"definitions"');
    expect(JSON.stringify(inputSchema)).not.toContain('"additionalProperties":{}');
  });

  test("publishes create_texture fill_color without duplicate string branches", async () => {
    createTool("create_texture", {
      description: "Create a texture.",
      parameters: createTextureParameters,
      execute: async () => "created",
    });
    const client = await connectClient(mode);
    const inputSchema = (await client.listTools()).tools[0]?.inputSchema;
    const fillColor = (inputSchema?.properties as Record<string, { anyOf: { type?: string }[] }>)?.fill_color;

    expect(fillColor?.anyOf.map(({ type }) => type)).toEqual(["array", "string"]);
  });

  test("rejects every texture cross-field refinement before execution", async () => {
    const execute = mock(async () => "created");
    createTool("create_texture", {
      description: "Create a texture.",
      parameters: createTextureParameters,
      execute,
    });
    const client = await connectClient(mode);
    const cases = [
      {
        args: { name: "invalid", data: "image.png", fill_color: "#ffffff" },
        error: "The 'data' and 'fill_color' properties cannot both be defined",
      },
      {
        args: { name: "invalid", uv_width: 32 },
        error: "Supply both uv_width and uv_height",
      },
      {
        args: { name: "invalid", pbr_channel: "normal" },
        error: "The 'group' property is required",
      },
    ];
    await Promise.all(cases.map(async ({ args, error }) => {
      const result = await client.callTool({ name: "create_texture", arguments: args });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        { type: "text", text: expect.stringContaining(error) },
      ]);
    }));
    expect(execute).not.toHaveBeenCalled();
  });

  test("passes defaults and once-transformed output to execute", async () => {
    const fieldTransform = mock((value: string) => `${value}!`);
    const objectTransform = mock((value: ITransformFields) => ({
      ...value,
      parsed: true,
    }));
    const parameters = z.object({
      label: z.string().transform(fieldTransform),
      count: z.number().default(2),
    }).transform(objectTransform);
    const execute = mock(async (args: z.infer<typeof parameters>) => JSON.stringify(args));
    createTool("transform", { description: "Transform input.", parameters, execute });
    expect(Object.keys(getAllToolDefinitions().transform!.inputSchema)).toEqual(["label", "count"]);
    const client = await connectClient(mode);
    const result = await client.callTool({ name: "transform", arguments: { label: "mark" } });

    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify({ label: "mark!", count: 2, parsed: true }) },
    ]);
    expect(fieldTransform).toHaveBeenCalledTimes(1);
    expect(objectTransform).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toEqual({ label: "mark!", count: 2, parsed: true });
  });

  test("awaits async refinements and rejects invalid input", async () => {
    const parameters = z.object({ name: z.string() }).refine(
      async ({ name }) => name !== "reserved",
      { message: "Name is reserved" },
    );
    const execute = mock(async () => "accepted");
    createTool("async_refinement", { description: "Validate input.", parameters, execute });
    const client = await connectClient(mode);
    const invalid = await client.callTool({ name: "async_refinement", arguments: { name: "reserved" } });
    const valid = await client.callTool({ name: "async_refinement", arguments: { name: "available" } });

    expect(invalid.isError).toBe(true);
    expect(invalid.content).toEqual([
      { type: "text", text: expect.stringContaining("Name is reserved") },
    ]);
    expect(valid.content).toEqual([{ type: "text", text: "accepted" }]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("preserves strict object validation before and inside effects", async () => {
    const parameters = z.object({ name: z.string() }).strict();
    const execute = mock(async () => "accepted");
    createTool("strict", { description: "Validate keys.", parameters, execute });
    createTool("strict_refined", {
      description: "Validate keys and name.",
      parameters: parameters.refine(({ name }) => name.length > 0),
      execute,
    });
    const client = await connectClient(mode);
    await Promise.all(["strict", "strict_refined"].map(async (name) => {
      const result = await client.callTool({ name, arguments: { name: "mark", unexpected: true } });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        { type: "text", text: expect.stringContaining("Unrecognized key") },
      ]);
    }));
    expect(execute).not.toHaveBeenCalled();
  });

  test("preserves passthrough properties through a refined schema", async () => {
    const parameters = z.object({ name: z.string() }).passthrough()
      .refine(({ tag }) => tag === "official", { message: "Tag must be official" });
    createTool("passthrough", {
      description: "Preserve extra fields.",
      parameters,
      execute: async (args) => JSON.stringify(args),
    });
    const client = await connectClient(mode);
    const result = await client.callTool({
      name: "passthrough",
      arguments: { name: "mark", tag: "official" },
    });

    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify({ name: "mark", tag: "official" }) },
    ]);
  });
});
