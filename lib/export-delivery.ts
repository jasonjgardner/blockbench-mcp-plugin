import { z } from "zod";
import { writeExportFile } from "@/lib/export-file";

/**
 * What every export tool does with its compiled file: save it, return it, or
 * only report on it. Shared by `export_model` and the GeckoLib export tools, so
 * their parameters, defaults and results stay the same.
 */

/** Parameters of every export tool. Free of Blockbench globals for the docs generator. */
export const exportDeliveryFields = {
  path: z
    .string()
    .optional()
    .describe(
      "Absolute path to save the file to; the user may have to approve access. Fails if the file exists unless overwrite is true."
    ),
  overwrite: z.boolean().default(false).describe("Replace an existing file at path."),
  max_content_length: z
    .number()
    .int()
    .min(0)
    .max(2_000_000)
    .optional()
    .describe(
      "Also return up to this many characters of the file (base64 if binary). Avoid unless you must read it: a whole model can fill your context with thousands of tokens. To save the file, use path. Omitted, no content is returned."
    ),
};

/** A compiled file and how the caller wants it delivered. */
export interface IExportDelivery {
  /** Tool name shown in the permission prompt and errors. */
  label: string;
  /** The complete file. */
  data: string | Uint8Array;
  path?: string;
  overwrite: boolean;
  /** Characters of the file to return; 0 or omitted returns none. */
  max_content_length?: number;
}

/** What happened to the file. The last three fields exist only when content was requested. */
export interface IExportOutcome {
  byte_length: number;
  wrote_to_path: string | null;
  hint?: string;
  encoding?: "utf-8" | "base64";
  truncated?: boolean;
  content?: string;
}

/**
 * Saves the file when a path is given and returns its content only on request.
 *
 * @throws {Error} When the file cannot be written; see {@link writeExportFile}.
 */
export function deliverExport({ label, data, path, overwrite, max_content_length = 0 }: IExportDelivery): IExportOutcome {
  const isText = typeof data === "string";
  const outcome = {
    byte_length: isText ? Buffer.byteLength(data, "utf8") : data.byteLength,
    wrote_to_path: path ? writeExportFile(path, data, overwrite, label) : null,
  };
  if (max_content_length === 0) {
    return path ? outcome : {
      ...outcome,
      hint: "Compiled only: nothing was saved or returned. Pass path to save the file.",
    };
  }
  const content = isText ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
  return {
    ...outcome,
    encoding: isText ? "utf-8" : "base64",
    truncated: content.length > max_content_length,
    content: content.slice(0, max_content_length),
  };
}
