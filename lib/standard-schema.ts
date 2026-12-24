import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const schemaMaps = new Set(["properties", "patternProperties", "definitions", "$defs", "dependentSchemas"]);
const schemaValues = new Set([
  "items", "additionalItems", "additionalProperties", "allOf", "anyOf", "oneOf",
  "not", "if", "then", "else", "contains", "propertyNames", "prefixItems",
  "unevaluatedItems", "unevaluatedProperties", "contentSchema",
]);

/**
 * Produces the constrained JSON Schema subset accepted by GitHub Copilot.
 * Runtime tool calls continue through the full Zod parser, so tuple constraints
 * and unconstrained value types remain enforced by the server.
 */
function normalizePublishedSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizePublishedSchema);
  if (!isRecord(value)) return value;

  const normalized = Object.fromEntries(Object.entries(value).map(([key, child]) => {
    if ((schemaMaps.has(key) || key === "dependencies") && isRecord(child)) {
      return [key, Object.fromEntries(Object.entries(child).map(([name, schema]) => [
        name,
        key === "dependencies" && Array.isArray(schema) ? schema : normalizePublishedSchema(schema),
      ]))];
    }
    return [key, schemaValues.has(key) ? normalizePublishedSchema(child) : child];
  }));
  const ref = normalized.$ref;
  const { additionalItems, definitions, ...unmappedSchema } = normalized;
  const schema: Record<string, unknown> = {
    ...unmappedSchema,
    ...(typeof ref === "string" && ref.startsWith("#/definitions/") && {
      $ref: ref.replace("#/definitions/", "#/$defs/"),
    }),
  };
  const migratedDefinitions = isRecord(definitions) ? { $defs: definitions } : {};
  const items = schema.items;
  if (Array.isArray(items)) {
    const { items: _items, ...tupleSchema } = schema;
    if (items.length === 0) {
      return {
        ...tupleSchema,
        ...migratedDefinitions,
        ...(additionalItems !== undefined && { items: additionalItems }),
      };
    }
    return {
      ...tupleSchema,
      prefixItems: items,
      ...migratedDefinitions,
      ...(additionalItems !== undefined && { items: additionalItems }),
    };
  }
  if (isRecord(schema.additionalProperties) && Object.keys(schema.additionalProperties).length === 0) {
    return {
      ...schema,
      ...migratedDefinitions,
      additionalProperties: true,
    };
  }
  return {
    ...schema,
    ...migratedDefinitions,
  };
}

export function publishedInputSchema(schema: z.ZodType): Record<string, unknown> & { type: "object" } {
  // @ts-ignore zod-to-json-schema's recursive generic type is too deep for the full tool catalog.
  const jsonSchema = zodToJsonSchema(schema, {
    $refStrategy: "none",
    pipeStrategy: "input",
    strictUnions: true,
    target: "jsonSchema7",
  });
  return {
    ...normalizePublishedSchema(jsonSchema) as Record<string, unknown>,
    type: "object",
    $schema: "https://json-schema.org/draft/2020-12/schema",
  };
}

/** Keep the public Zod 3 plugin API while supplying SDK v2's Standard JSON Schema contract. */
export function standardSchema<T extends z.ZodTypeAny>(schema: T, publishInput = false): StandardSchemaWithJSON<z.input<T>, z.output<T>> {
  // @ts-ignore zod-to-json-schema's recursive generic exceeds TypeScript's depth for the tool catalog.
  const jsonSchema = (): Record<string, unknown> => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" });
  return {
    "~standard": {
      ...schema["~standard"],
      jsonSchema: { input: publishInput ? () => publishedInputSchema(schema) : jsonSchema, output: jsonSchema },
    },
  };
}
