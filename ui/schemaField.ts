import { z } from "zod";

interface ISchemaField {
  type: "text" | "number" | "checkbox" | "select" | "textarea";
  isOptional?: boolean;
  description?: string;
  defaultValue?: unknown;
  enumValues?: string[];
  min?: number;
  max?: number;
  jsonType?: "array" | "object";
}

/** Read input metadata for both dialogs without running refinements or transforms. */
export function getZodTypeMeta(schema: z.core.$ZodType): ISchemaField {
  if (!(schema instanceof z.ZodType)) return { type: "text" };
  const description = schema.description;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable ||
      schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) {
    const inner = getZodTypeMeta(schema.unwrap());
    return {
      ...inner,
      description: description ?? inner.description,
      isOptional: true,
      defaultValue: schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault
        ? schema.def.defaultValue : inner.defaultValue,
    };
  }
  if (schema instanceof z.ZodPipe) {
    const input = getZodTypeMeta(schema.in);
    return { ...input, description: description ?? input.description };
  }
  if (schema instanceof z.ZodNumber) {
    const { minValue, maxValue } = schema;
    return {
      type: "number",
      description,
      min: minValue !== null && Number.isFinite(minValue) ? minValue : undefined,
      max: maxValue !== null && Number.isFinite(maxValue) ? maxValue : undefined,
    };
  }
  if (schema instanceof z.ZodEnum) {
    return { type: "select", description, enumValues: schema.options.map(String) };
  }
  switch (schema.type) {
    case "boolean":
      return { type: "checkbox", description };
    case "array":
    case "tuple":
      return { type: "textarea", description, jsonType: "array" };
    case "record":
    case "object":
      return { type: "textarea", description, jsonType: "object" };
    case "union":
      return { type: "textarea", description };
    default:
      return { type: "text", description };
  }
}
