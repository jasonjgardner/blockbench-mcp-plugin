/** Fallback client label when the MCP session never identified itself during `initialize`. */
export const UNKNOWN_AGENT = "Unknown MCP client";

/** Client names come from the network, so they are bounded before reaching project files. */
export const MAX_AGENT_NAME_LENGTH = 64;

const AGENT_SEPARATOR = ", ";

/**
 * Normalizes a client-supplied name: control characters and the list
 * separator become spaces, whitespace collapses, and the length is capped.
 * Returns `undefined` when nothing printable remains.
 */
export function sanitizeAgentName(raw: string | undefined): string | undefined {
  const cleaned = raw?.replace(/[\p{C},]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_AGENT_NAME_LENGTH).trim();
  return cleaned || undefined;
}

/** Splits a stored `ai_agents` value into trimmed, non-empty names. */
export function parseAgents(list: string | undefined): readonly string[] {
  if (!list) return [];
  return list.split(",").map(name => name.trim()).filter(name => name.length > 0);
}

/** Unions `added` into an existing `ai_agents` value, preserving first-seen order. */
export function mergeAgents(existing: string | undefined, added: Iterable<string>): string {
  const names = [...parseAgents(existing), ...[...added].flatMap(name => sanitizeAgentName(name) ?? [])];
  return [...new Set(names)].join(AGENT_SEPARATOR);
}
