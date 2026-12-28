import { z } from "zod";
import type { IPromptSpec } from "@/lib/factories";
import { getPromptOverride } from "@/lib/promptOverrides";
import catalog from "@/skills/catalog.json";

// Shared by the docs and desktop registration. Never read skill files here.
interface LegacyPrompt extends IPromptSpec {
  skills: string[];
}

const nativeAccess = "Use requireNativeModule() for native modules and handle denied permissions.";

export const legacyPrompts: LegacyPrompt[] = [
  {
    name: "blockbench_native_apis",
    description: `Deprecated. Use the blockbench-plugins skill for native APIs. ${nativeAccess}`,
    skills: ["blockbench-plugins"],
    status: "stable",
  },
  {
    name: "blockbench_code_eval_safety",
    description: `Deprecated. Use the blockbench-mcp-overview and blockbench-plugins skills. Prefer dedicated tools over code evaluation. ${nativeAccess}`,
    skills: ["blockbench-mcp-overview", "blockbench-plugins"],
    status: "stable",
  },
  {
    name: "model_creation_strategy",
    title: "Model Creation Strategy",
    description: "Deprecated. Use the blockbench-use and blockbench-modeling skills to create a model.",
    skills: ["blockbench-use", "blockbench-modeling"],
    argsSchema: z.object({
      format: z.enum(["java_block", "bedrock"]).optional().describe("Target model format."),
      approach: z.enum(["ui", "programmatic", "import"]).optional().describe("Creation approach to use."),
    }),
    status: "stable",
  },
  {
    name: "hytale_model_creation",
    title: "Hytale Model Creation Guide",
    description: "Deprecated. Use the blockbench-hytale skill to create a character or prop.",
    skills: ["blockbench-hytale"],
    argsSchema: z.object({
      format_type: z.enum(["character", "prop", "both"])
        .describe("Which format type to focus on.").optional().default("both"),
    }),
    status: "experimental",
  },
  {
    name: "hytale_animation_workflow",
    title: "Hytale Animation Workflow",
    description: "Deprecated. Use the blockbench-hytale and blockbench-animation skills to animate a Hytale model.",
    skills: ["blockbench-hytale", "blockbench-animation"],
    argsSchema: z.object({
      animation_type: z.enum(["walk", "idle", "attack", "general"])
        .describe("Type of animation to focus on.").optional().default("general"),
    }),
    status: "experimental",
  },
  {
    name: "hytale_attachments",
    title: "Hytale Attachments System",
    description: "Deprecated. Use the blockbench-hytale skill to manage attachments.",
    skills: ["blockbench-hytale"],
    status: "experimental",
  },
];

/** Legacy MCP clients can read the same entry points through ordinary resources/read. */
export function getPromptContent(name: string, args: Record<string, unknown> = {}): string {
  const override = getPromptOverride(name);
  if (override) return override;
  const prompt = legacyPrompts.find(entry => entry.name === name);
  if (!prompt) return "";

  const lines = [prompt.description];
  for (const skill of prompt.skills) {
    const entry = catalog.entries.find(item => item.frontmatter.name === skill);
    if (entry) lines.push(`Read ${entry.uri} with resources/read.`);
  }
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string") continue;
    lines.push(`${key}: ${value}`);
    // Older model strategies were assembled from separately overridable fragments.
    if (name === "model_creation_strategy") {
      const fragment = key === "approach" ? `model_creation_${value}` : value === "bedrock" ? "bedrock_block" : value;
      const custom = getPromptOverride(fragment);
      if (custom) lines.push(custom);
    }
  }
  return lines.join("\n");
}
