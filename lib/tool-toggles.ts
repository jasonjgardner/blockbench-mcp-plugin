/**
 * Tools the user turned off in Settings > General > Manage MCP tools.
 *
 * Only names that are off are stored, so tools added by an update or by another
 * plugin start on. Names without a registered tool are kept: a plugin that
 * loads later finds its tools still off.
 *
 * @module
 */

const STORAGE_KEY = "bbmcp_disabled_tools";
const turnedOff = new Set<string>();

/** Replaces the in-memory choices with the saved ones. */
export function loadToolToggles(): void {
  turnedOff.clear();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(stored)) return;
    stored.forEach((name: unknown) => {
      if (typeof name === "string" && name) turnedOff.add(name);
    });
  } catch {
    // Storage may be unavailable or contain malformed JSON; every tool stays on.
  }
}

/** Whether the user turned this tool off. */
export function isToolTurnedOff(name: string): boolean {
  return turnedOff.has(name);
}

/**
 * Records and saves the user's choice for several tools at once.
 *
 * @returns Whether the choice was saved. If not, it still applies until Blockbench restarts.
 */
export function saveToolToggles(names: readonly string[], on: boolean): boolean {
  names.forEach(name => {
    if (on) turnedOff.delete(name);
    else turnedOff.add(name);
  });
  try {
    if (turnedOff.size) localStorage.setItem(STORAGE_KEY, JSON.stringify([...turnedOff].sort()));
    else localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch (error) {
    console.warn("[MCP] Could not save which tools are turned off", error);
    return false;
  }
}

/** Forgets every choice, in memory and in storage. */
export function clearToolToggles(): void {
  saveToolToggles([...turnedOff], true);
}
