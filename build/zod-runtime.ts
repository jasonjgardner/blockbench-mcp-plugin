/**
 * Explains why a desktop bundle would fail on mixed Zod runtimes, or returns null.
 *
 * Tool registration and `z.toJSONSchema` need the plugin and the MCP SDK to share
 * one Zod 4 runtime. A stale `node_modules` can keep Zod 3 at the root and nest
 * Zod 4 under the SDK: that still bundles, then throws while the plugin loads.
 *
 * @param inputs Module paths from the bundle's metafile.
 */
export function zodRuntimeProblem(inputs: readonly string[]): string | null {
  const paths = inputs.map(path => path.replaceAll("\\", "/"));
  const zod3 = paths.some(path => /(?:^|\/)node_modules\/zod\/(?:v3|lib)\//.test(path));
  // Bun can elide re-export entry points. Count the schema implementation.
  const zod4 = paths.filter(path => path.endsWith("/zod/v4/core/schemas.js"));
  if (!zod3 && zod4.length === 1) return null;

  const found = [...(zod3 ? ["Zod 3"] : []), ...zod4].join(", ") || "none";
  return `The bundle must contain exactly one Zod 4 runtime (found: ${found}). Delete node_modules and run \`bun install --frozen-lockfile\`, then build again.`;
}
