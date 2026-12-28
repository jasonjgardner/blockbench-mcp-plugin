// Keep the original key so upgrades preserve custom prompts, even when offline.
const key = "bbmcp_prompt_overrides";
const overrides = new Map<string, string>();

export function loadPromptOverrides(): void {
  overrides.clear();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return;
    for (const [name, text] of Object.entries(stored)) {
      if (typeof text === "string" && text) overrides.set(name, text);
    }
  } catch {
    // Storage may be unavailable or contain malformed JSON.
  }
}

export function getPromptOverride(name: string): string | undefined {
  return overrides.get(name);
}

export function hasPromptOverride(name: string): boolean {
  return overrides.has(name);
}

export function setPromptOverride(name: string, content: string): void {
  if (content) overrides.set(name, content);
  else overrides.delete(name);
  try {
    if (overrides.size) localStorage.setItem(key, JSON.stringify(Object.fromEntries(overrides)));
    else localStorage.removeItem(key);
  } catch (error) {
    console.warn("[MCP] Could not persist prompt overrides", error);
  }
}

export function clearPromptOverride(name: string): void {
  setPromptOverride(name, "");
}
