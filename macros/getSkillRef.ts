import { version } from "../package.json";

/** Pin both bundles to the CI revision, or to the release tag for local builds. */
export function getSkillRef(): string {
  return Bun.env.MCP_SKILL_REF || `v${version}`;
}
