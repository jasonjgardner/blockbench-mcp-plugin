/// <reference types="three" />
/// <reference types="blockbench-types" />
import { z } from "zod";
import { createTool, type IToolSpec } from "@/lib/factories";
import { STATUS_EXPERIMENTAL, STATUS_STABLE } from "@/lib/constants";
import { getProjectFileResource } from "@/lib/projectResources";
import { createEmbeddedExport, createJsonResult } from "@/lib/tool-results";
import { isGeckolibFormat } from "@/lib/geckolib";
import { deliverExport, exportDeliveryFields } from "@/lib/export-delivery";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { ToolCondition } from "@/server/tool-conditions";

/** Content limit for an embedded export that names none. */
const DEFAULT_EMBEDDED_LENGTH = 100_000;

/** GeckoLib's default codec is the .bbmodel project, not the files the game loads. */
const GECKOLIB_NOTICE =
  "This is the Blockbench project, not the game files. For those, use geckolib_export_model, geckolib_export_animations and geckolib_export_display.";

/** Options for listing registered codecs without requiring an open project. */
export const listExportFormatsParameters = z.object({
  only_current_format: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "If true, only return codecs compatible with the current project's format."
    ),
});

/** Export selection, optional local destination, and bounded MCP result format. */
export const exportModelParameters = z.object({
  codec_id: z
    .string()
    .optional()
    .describe(
      "Codec ID to use for export (e.g., 'obj', 'gltf', 'project', 'bedrock'). If omitted, uses the current project format's codec. Use `list_export_formats` to see available IDs."
    ),
  options: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Codec-specific export options, merged over the codec's configured export options (keys match the native export dialog). glTF ('gltf'): encoding ('ascii' | 'binary'), scale, embed_textures, armature (export groups as skinned bones), animations, and merge_armature (Blockbench 5.2+; default false exports one SkinnedMesh per armature child mesh, true merges each armature's meshes into a single SkinnedMesh)."
    ),
  ...exportDeliveryFields,
  result_format: z.enum(["text", "embedded"]).default("text").describe(
    "embedded returns the complete file as an MCP resource block, up to max_content_length (default 100000); larger files return a truncated preview. It costs as much context as text content."
  ),
});

/** Discoverable export tools; runtime codec conditions are evaluated on every call. */
export const exportToolDocs: IToolSpec[] = [
  {
    name: "list_export_formats",
    description:
      "Lists registered export codecs, file extensions, compile/export support, and availability under the native export action's condition. Use before `export_model` to pick a codec.",
    annotations: {
      title: "List Export Formats",
      readOnlyHint: true,
    },
    parameters: listExportFormatsParameters,
    status: STATUS_STABLE,
  },
  {
    name: "export_model",
    description:
      "Compiles the current project through a codec whose native export action is available. Pass path to save the file (requires Blockbench filesystem permission). Returns only the outcome (codec, file name, size, saved path); requesting the file's content can fill your context. Partial codec options merge over the configured defaults; for glTF armatures, options.merge_armature=true merges each armature's meshes into one SkinnedMesh. Use `list_export_formats` to discover codecs.",
    condition: { project: true },
    annotations: {
      title: "Export Model",
      // Writing to `path` can replace a file (with overwrite: true).
      destructiveHint: true,
      openWorldHint: true,
    },
    parameters: exportModelParameters,
    status: STATUS_EXPERIMENTAL,
  },
];

interface ICodecSummary {
  id: string;
  name: string;
  extension: string | null;
  has_compile: boolean;
  has_export: boolean;
  supports_partial_export: boolean;
  belongs_to_current_format: boolean;
  available: boolean;
}

function isExportAvailable(codec: { export_action?: { condition?: ToolCondition } }): boolean {
  if (!Project) return false;
  try {
    return !codec.export_action || Condition(codec.export_action.condition);
  } catch {
    // A third-party codec's condition must not make every other codec undiscoverable.
    return false;
  }
}

function isStringifiable(value: unknown): value is string {
  return typeof value === "string";
}

function toTextContent(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (isStringifiable(raw)) return raw;
  if (raw instanceof ArrayBuffer) {
    return `[binary: ${raw.byteLength} bytes]`;
  }
  if (typeof raw === "object") {
    try {
      return JSON.stringify(raw, null, 2);
    } catch {
      return String(raw);
    }
  }
  return String(raw);
}

/** Registers codec discovery and export tools without evaluating host globals at import time. */
export function registerExportTools(): void {
  createTool(exportToolDocs[0].name, {
    ...exportToolDocs[0],
    async execute({ only_current_format }) {
      // @ts-ignore - Codecs is a Blockbench global
      const registry = Codecs as Record<string, unknown>;
      // @ts-ignore - Format is a Blockbench global
      const currentFormatCodecId = (Format as { codec?: { id?: string } } | undefined)
        ?.codec?.id;

      const summaries: ICodecSummary[] = Object.entries(registry).map(
        ([id, codec]) => {
          const c = codec as {
            id?: string;
            name?: string;
            extension?: string;
            compile?: unknown;
            export?: unknown;
            support_partial_export?: boolean;
            export_action?: { condition?: ToolCondition };
          };
          return {
            id,
            name: c.name ?? id,
            extension: c.extension ?? null,
            has_compile: typeof c.compile === "function",
            has_export: typeof c.export === "function",
            supports_partial_export: Boolean(c.support_partial_export),
            belongs_to_current_format: c.id === currentFormatCodecId,
            available: isExportAvailable(c),
          };
        }
      );

      const filtered = only_current_format
        ? summaries.filter((s) => s.belongs_to_current_format)
        : summaries;

      return JSON.stringify(
        {
          current_format_codec: currentFormatCodecId ?? null,
          count: filtered.length,
          codecs: filtered.sort((a, b) => a.id.localeCompare(b.id)),
        }
      );
    },
  }, exportToolDocs[0].status);

  createTool(exportToolDocs[1].name, {
    ...exportToolDocs[1],
    async execute({ codec_id, options, path, overwrite, max_content_length, result_format }): Promise<CallToolResult> {
      if (!Project) {
        throw new Error(
          "No project is open. Use `create_project` or open a project first."
        );
      }
      const project = Project;
      const usesGeckolib = isGeckolibFormat();

      // @ts-ignore - Codecs is a Blockbench global
      const registry = Codecs as Record<
        string,
        {
          id?: string;
          name?: string;
          extension?: string;
          // Some codecs (e.g. glTF) return a Promise from compile().
          compile?: (opts?: unknown) => unknown | Promise<unknown>;
          getExportOptions?: () => Record<string, unknown>;
          fileName?: () => string;
          export_action?: { condition?: ToolCondition };
        }
      >;

      // @ts-ignore - Format is a Blockbench global
      const formatCodec = (Format as { codec?: { id?: string } } | undefined)?.codec;
      const resolvedId = codec_id ?? formatCodec?.id;

      if (!resolvedId) {
        throw new Error(
          "No codec_id provided and the current project format has no default codec. Use `list_export_formats` to pick one."
        );
      }

      const codec = registry[resolvedId];
      if (!codec) {
        const available = Object.keys(registry).sort().slice(0, 20).join(", ");
        throw new Error(
          `Codec "${resolvedId}" not found. Available (first 20): ${available}. Use \`list_export_formats\` for the full list.`
        );
      }

      if (typeof codec.compile !== "function") {
        throw new Error(
          `Codec "${resolvedId}" does not support programmatic export (no compile() method).`
        );
      }

      if (!isExportAvailable(codec)) {
        throw new Error(
          `Codec "${resolvedId}" is unavailable in the current project or mode. Use \`list_export_formats\` to find an available codec.`
        );
      }

      // Merge partial options over the configured defaults, as the native
      // glTF codec does, so passing only e.g. { merge_armature: true } keeps
      // every other export setting.
      const defaultOptions = typeof codec.getExportOptions === "function"
        ? codec.getExportOptions()
        : undefined;
      const effectiveOptions = options ? { ...defaultOptions, ...options } : defaultOptions;
      const fileName = typeof codec.fileName === "function" ? codec.fileName() : project.name;

      // Await so async codecs (glTF/etc.) resolve before we stringify/write.
      // Sync codecs (obj, bedrock, project) pass through via Promise.resolve.
      const rawResult = await Promise.resolve(codec.compile(effectiveOptions));

      const isArrayBuffer = rawResult instanceof ArrayBuffer;
      const isBinaryView = ArrayBuffer.isView(rawResult);
      const binaryBuffer = isArrayBuffer
        ? Buffer.from(rawResult as ArrayBuffer)
        : isBinaryView
          ? Buffer.from(
              (rawResult as ArrayBufferView).buffer,
              (rawResult as ArrayBufferView).byteOffset,
              (rawResult as ArrayBufferView).byteLength
            )
          : null;

      const text = binaryBuffer ? null : toTextContent(rawResult);
      const contentLimit = max_content_length ?? (result_format === "embedded" ? DEFAULT_EMBEDDED_LENGTH : 0);
      const outcome = {
        codec: {
          id: resolvedId,
          name: codec.name ?? resolvedId,
          extension: codec.extension ?? null,
        },
        file_name: fileName,
        ...deliverExport({
          label: "export_model",
          data: binaryBuffer ?? (text ?? ""),
          path,
          overwrite,
          max_content_length: contentLimit,
        }),
        ...(codec_id === undefined && usesGeckolib && { notice: GECKOLIB_NOTICE }),
      };
      const { content, encoding, truncated } = outcome;
      if (content === undefined || encoding === undefined) return createJsonResult(outcome);

      const embedded = result_format === "embedded" && !truncated
        ? createEmbeddedExport({
          projectId: project.uuid,
          codecId: resolvedId,
          fileName,
          extension: codec.extension,
          content,
          encoding,
        })
        : undefined;
      const metadata = {
        ...outcome,
        content: embedded ? null : content,
        resource_uri: embedded?.resource.uri ?? null,
      };
      const projectLink = Project === project
        ? [{ type: "resource_link" as const, ...getProjectFileResource(project) }]
        : [];
      return {
        content: [
          { type: "text", text: JSON.stringify(metadata) },
          ...(embedded ? [embedded] : []),
          ...projectLink,
        ],
        structuredContent: metadata,
      };
    },
  }, exportToolDocs[1].status);
}
