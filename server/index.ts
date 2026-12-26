export { default as server } from "./server";
export * as tools from "./tools";
// Import resources.ts for side effects (registers resources via createResource)
import "./resources";
export { resources, prompts } from "@/lib/factories";
