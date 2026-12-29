import { describe, expect, test } from "bun:test";
import { zodRuntimeProblem } from "./zod-runtime";

const ROOT_ZOD_4 = "node_modules/zod/v4/core/schemas.js";
const SERVER_ZOD_4 = "node_modules/@modelcontextprotocol/server/node_modules/zod/v4/core/schemas.js";
const CORE_ZOD_4 = "node_modules/@modelcontextprotocol/core/node_modules/zod/v4/core/schemas.js";

describe("zodRuntimeProblem", () => {
  test("accepts one shared Zod 4 runtime", () => {
    expect(zodRuntimeProblem(["index.ts", ROOT_ZOD_4])).toBeNull();
    expect(zodRuntimeProblem([ROOT_ZOD_4.replaceAll("/", "\\")])).toBeNull();
  });

  test.each(["node_modules/zod/v3/types.js", "node_modules/zod/lib/index.mjs", "node_modules\\zod\\v3\\types.js"])(
    "rejects Zod 3 left at the root beside the SDK's Zod 4 (%s)",
    zod3 => {
      expect(zodRuntimeProblem([zod3, SERVER_ZOD_4])).toContain("found: Zod 3, ");
    },
  );

  test("rejects duplicate and missing Zod 4 runtimes", () => {
    expect(zodRuntimeProblem([SERVER_ZOD_4, CORE_ZOD_4])).toContain(`found: ${SERVER_ZOD_4}, ${CORE_ZOD_4}`);
    expect(zodRuntimeProblem(["index.ts"])).toContain("found: none");
  });
});
