import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

/** Keep the public Zod 3 plugin API while supplying SDK v2's Standard JSON Schema contract. */
export function standardSchema<T extends z.ZodTypeAny>(schema: T): StandardSchemaWithJSON<z.input<T>, z.output<T>> {
  // @ts-ignore zod-to-json-schema's recursive generic exceeds TypeScript's depth for the tool catalog.
  const jsonSchema = (): Record<string, unknown> => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" });
  return {
    "~standard": {
      ...schema["~standard"],
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    },
  };
}
