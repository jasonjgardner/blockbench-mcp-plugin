export const skillRepository = "jasonjgardner/blockbench-mcp-project";
// Keep skill directories on the same authority so ../sibling/SKILL.md resolves correctly.
export const skillBaseUri = "skill://blockbench/";

/** Validate the pin before constructing a Git, CDN or local cache path. */
export function skillCacheRoot(source: { repository: string; revision: string }): string {
  if (source?.repository !== skillRepository ||
      typeof source.revision !== "string" || !/^[0-9a-f]{40}$/.test(source.revision)) {
    throw new Error("Invalid skill source. Expected the Blockbench MCP project and a full lowercase commit SHA.");
  }
  return `.skill-cache/${source.revision}`;
}
