import { z } from "zod";
import { toolManifest, promptDocs, resourceDocs } from "./docs-manifest";
import type { IToolSpec, IPromptSpec, IResourceSpec } from "@/lib/factories";
import { version } from "@/package.json";
import { log } from "./utils";
import { bundlePages } from "./pages/site";
import type { IDocOutput, IToolDocEntry, IPromptDocEntry, IResourceDocEntry } from "./pages/cards";

// ============================================================================
// Schema Conversion
// ============================================================================

function convertSchema(name: string, schema: z.ZodType): object {
  try {
    const { $schema, ...definition } = z.toJSONSchema(schema, {
      target: "draft-07",
      io: "input",
      unrepresentable: "any",
    });
    return { $ref: "#/definitions/" + name, definitions: { [name]: definition }, $schema };
  } catch (cause) {
    throw new Error(`Failed to convert schema for "${name}"`, { cause });
  }
}

function convertToolSpec(spec: IToolSpec, category: string): IToolDocEntry {
  return {
    name: spec.name,
    title: spec.annotations?.title ?? spec.name,
    description: spec.description,
    status: spec.status,
    category,
    annotations: {
      destructiveHint: spec.annotations?.destructiveHint,
      idempotentHint: spec.annotations?.idempotentHint,
      readOnlyHint: spec.annotations?.readOnlyHint,
      openWorldHint: spec.annotations?.openWorldHint,
    },
    parameters: convertSchema(spec.name, spec.parameters),
  };
}

function convertPromptSpec(spec: IPromptSpec): IPromptDocEntry {
  return {
    name: spec.name,
    title: spec.title ?? spec.name,
    description: spec.description,
    status: spec.status,
    deprecated: spec.deprecated,
    arguments: spec.argsSchema ? convertSchema(spec.name, spec.argsSchema) : null,
  };
}

function convertResourceSpec(spec: IResourceSpec): IResourceDocEntry {
  return {
    name: spec.name,
    title: spec.title ?? spec.name,
    description: spec.description,
    uriTemplate: spec.uriTemplate,
  };
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  log.header("Blockbench MCP Documentation Generator");

  log.step("Collecting tool specs...");
  const tools: IToolDocEntry[] = [];
  for (const { category, tools: specs } of toolManifest) {
    for (const spec of specs) {
      tools.push(convertToolSpec(spec, category));
    }
  }
  log.info(`  ${tools.length} tools across ${toolManifest.length} categories`);

  log.step("Collecting prompt specs...");
  const prompts = promptDocs.map(convertPromptSpec);
  log.info(`  ${prompts.length} prompts`);

  log.step("Collecting resource specs...");
  const resources = resourceDocs.map(convertResourceSpec);
  log.info(`  ${resources.length} resources`);

  const output: IDocOutput = {
    version,
    generatedAt: new Date().toISOString(),
    tools,
    prompts,
    resources,
  };

  const docsDir = import.meta.dir + "/../docs";
  log.step("Bundling the landing page, comparison page and tool reference...");
  for (const [name, contents] of await bundlePages(output, Bun.env.PAGES_DEPLOY_PATH)) {
    await Bun.write(`${docsDir}/${name}`, contents);
    log.info(`  ${name}`);
  }
  await Bun.write(`${docsDir}/api.json`, JSON.stringify(output, null, 2));

  log.success(
    `Documentation generated: ${tools.length} tools, ${prompts.length} prompts, ${resources.length} resources`
  );
}

main().catch((err) => {
  log.error(`Documentation generation failed: ${err}`);
  process.exit(1);
});
