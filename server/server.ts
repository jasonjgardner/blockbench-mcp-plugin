/// <reference types="three" />
/// <reference types="blockbench-types" />
import { VERSION } from "@/lib/constants";
import { McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type { JSONRPCRequest, RequestId, ServerContext } from "@modelcontextprotocol/server";
import { withResourceErrors } from "@/lib/resourceErrors";
import { registerSkills } from "@/lib/skills";

let serverInstance: McpServer | null = null;

/** Options for {@link createServer}. */
export interface ICreateServerOptions {
  /**
   * Called when the client cancels a request and the SDK aborts its handler.
   * The SDK then sends no response; a transport that must still close the
   * request's HTTP exchange answers it here.
   */
  onRequestCancelled?: (requestId: RequestId) => void;
  /** Instructions sent to clients in the initialize result (`mcp_instructions` setting); omitted when blank. */
  instructions?: string;
}

/**
 * Creates a new MCP server instance using the official SDK
 */
export function createServer(options: ICreateServerOptions = {}): McpServer {
  const instructions = options.instructions?.trim();
  const server = new McpServer({
    name: "Blockbench MCP",
    version: VERSION,
  }, {
    ...(instructions ? { instructions } : {}),
    debouncedNotificationMethods: [
      "notifications/tools/list_changed",
      "notifications/resources/list_changed",
    ],
  });
  // Handlers still running. The SDK aborts a handler only on
  // notifications/cancelled, not when the connection closes; abort the rest
  // then, so tools that wait can stop.
  const running = new Set<AbortController>();
  const onclose = server.server.onclose;
  server.server.onclose = () => {
    running.forEach((controller) => controller.abort(new Error("The MCP connection closed.")));
    running.clear();
    onclose?.();
  };
  // The SDK parses resource URLs before invoking registered resource callbacks.
  // Wrap its public handler registration boundary so malformed URLs are Invalid
  // Params, while keeping SDK routing, templates, and capability handling intact.
  // Each handler also gets its own abort signal, aborted when the SDK cancels the
  // request (reported through onRequestCancelled) or when the connection closes.
  server.server.setRequestHandler = new Proxy(server.server.setRequestHandler, {
    apply(target, receiver, args: unknown[]) {
      const handler = args.at(-1);
      if (typeof handler !== "function") throw new TypeError("Expected an MCP request handler.");
      const wrapped = async (request: JSONRPCRequest, extra: ServerContext): Promise<unknown> => {
        const controller = new AbortController();
        const cancel = (): void => {
          controller.abort(extra.mcpReq.signal.reason);
          options.onRequestCancelled?.(extra.mcpReq.id);
        };
        // A cancellation sent in the same batch as its request is processed first.
        if (extra.mcpReq.signal.aborted) cancel();
        else extra.mcpReq.signal.addEventListener("abort", cancel, { once: true });
        running.add(controller);
        const scoped = { ...extra, mcpReq: { ...extra.mcpReq, signal: controller.signal } };
        try {
          if (request.method !== "resources/read") return await handler(request, scoped);
          const uri: unknown = request.params?.uri;
          try {
            if (typeof uri !== "string") throw new Error("Resource URI must be a string.");
            new URL(uri);
          } catch {
            throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid resource URI.", { uri });
          }
          return await withResourceErrors(() => handler(request, scoped), uri);
        } finally {
          running.delete(controller);
          extra.mcpReq.signal.removeEventListener("abort", cancel);
        }
      };
      return Reflect.apply(target, receiver, [...args.slice(0, -1), wrapped]);
    },
  });
  server.server.registerCapabilities({ tools: { listChanged: true }, resources: { listChanged: true } });
  registerSkills(server);
  return server;
}

/**
 * Gets the current server instance
 */
export function getServer() {
  if (!serverInstance) {
    serverInstance = createServer();
  }
  return serverInstance;
}

/**
 * Replaces the current server instance with a new one
 * @param newServer - The new server instance
 */
export function setServer(newServer: McpServer) {
  serverInstance = newServer;
}

// Export the default server instance
const server = getServer();
export default server;
