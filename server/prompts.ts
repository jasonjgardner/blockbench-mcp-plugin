import { z } from "zod";
import { createPrompt } from "@/lib/factories";
import { isHytalePluginInstalled } from "@/lib/hytale";
import { getPromptContent, legacyPrompts } from "@/lib/legacyPrompts";

/** Keep existing prompt names and arguments available during the transition to skills. */
export function registerLegacyPrompts(): void {
  const hytale = isHytalePluginInstalled();
  for (const { name, title, description, argsSchema, status } of legacyPrompts) {
    if (name.startsWith("hytale_") && !hytale) continue;
    createPrompt(name, {
      title,
      description,
      argsSchema: argsSchema ?? z.object({}),
      generate(args) {
        const text = getPromptContent(name, args);
        return { messages: [{ role: "user", content: { type: "text", text } }] };
      },
    }, status);
  }
}
