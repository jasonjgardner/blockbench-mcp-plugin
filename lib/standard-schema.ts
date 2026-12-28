import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";

/** Publish inlined input fields in the JSON Schema subset supported by Copilot. */
export function publishedInputSchema(schema: z.ZodType): Record<string, unknown> & { type: "object" } {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io: "input",
    reused: "inline",
    unrepresentable: "any",
    override({ jsonSchema }) {
      const additional = jsonSchema.additionalProperties;
      if (additional && typeof additional === "object" && Object.keys(additional).length === 0) {
        jsonSchema.additionalProperties = true;
      }
      // Draft 2020-12 requires a nonempty prefixItems array, even for an empty tuple.
      if (Array.isArray(jsonSchema.prefixItems) && jsonSchema.prefixItems.length === 0) {
        delete jsonSchema.prefixItems;
        jsonSchema.minItems = 0;
      }
    },
  });
  return { ...json, type: "object" };
}

// An HTTP byte limit still admits millions of small array elements. Bound the
// work before parsing, including nested arrays and third-party tool schemas
// that have no .max(). This limit applies only to incoming MCP arguments.
const MAX_ARRAY_ITEMS = 100_000;

function exceedsArrayBudget(input: unknown): boolean {
  const pending: unknown[] = [input];
  let remaining = MAX_ARRAY_ITEMS;
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      remaining -= value.length;
      if (remaining < 0) return true;
      for (const item of value) {
        if (item && typeof item === "object") pending.push(item);
      }
    } else {
      for (const key of Object.keys(value)) {
        const item = (value as Record<string, unknown>)[key];
        if (item && typeof item === "object") pending.push(item);
      }
    }
  }
  return false;
}

/** Validate once, including async transforms, and publish the SDK's input schema. */
export function standardSchema<T extends z.ZodType>(schema: T, publishInput = false): StandardSchemaWithJSON<z.input<T>, z.output<T>> {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      async validate(input) {
        if (exceedsArrayBudget(input)) {
          return { issues: [{ message: `MCP arguments exceed ${MAX_ARRAY_ITEMS.toLocaleString("en-US")} total array items. Split the request into smaller batches.` }] };
        }
        const result = await schema.safeParseAsync(input);
        return result.success ? { value: result.data } : { issues: result.error.issues };
      },
      jsonSchema: {
        ...standard.jsonSchema,
        input: publishInput ? () => publishedInputSchema(schema) : standard.jsonSchema.input,
      },
    },
  };
}
