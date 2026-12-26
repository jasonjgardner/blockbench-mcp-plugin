import { afterEach, expect, test } from "bun:test";
import { useGlobals } from "@/tests/helpers/globals";
import { getPromptContent, legacyPrompts } from "@/lib/legacyPrompts";
import { clearPromptOverride, hasPromptOverride, loadPromptOverrides, setPromptOverride } from "./promptOverrides";
import catalog from "@/skills/catalog.json";

const storage = new Map<string, string>();
const key = "bbmcp_prompt_overrides";
const name = "model_creation_strategy";

useGlobals(() => ({
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, text: string) => storage.set(key, text),
    removeItem: (key: string) => storage.delete(key),
  },
}));

afterEach(() => {
  storage.clear();
  loadPromptOverrides();
});

test("all migration targets exist in the skill catalog", () => {
  for (const prompt of legacyPrompts) {
    for (const skill of prompt.skills) {
      const entry = catalog.entries.find(item => item.frontmatter.name === skill);
      expect(entry).toBeDefined();
      expect(getPromptContent(prompt.name)).toContain(entry!.uri);
    }
  }
});

test("a saved override survives reload and reset restores skill guidance", () => {
  storage.set(key, JSON.stringify({ bedrock_block: "My format notes", [name]: "Old override" }));
  loadPromptOverrides();
  expect(getPromptContent(name)).toBe("Old override");
  setPromptOverride(name, "New override");
  loadPromptOverrides();
  expect(getPromptContent(name, { format: "bedrock" })).toBe("New override");
  clearPromptOverride(name);
  loadPromptOverrides();
  expect(hasPromptOverride(name)).toBe(false);
  expect(getPromptContent(name)).toContain("blockbench-modeling");
  expect(getPromptContent(name, { format: "bedrock" })).toContain("My format notes");
});

test("invalid storage and stale manifest caches cannot replace skill guidance", () => {
  storage.set(key, "{");
  storage.set("bbmcp_prompt_manifest", JSON.stringify({ prompts: { [name]: "Stale" } }));
  loadPromptOverrides();
  expect(getPromptContent(name)).toStartWith("Deprecated.");
});
