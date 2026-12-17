/**
 * A minimal, stateless MCP server core: JSON-RPC 2.0 over Streamable HTTP, JSON responses, no sessions, no streaming.
 * It knows nothing about the diary; a server definition supplies its name, instructions and tools.
 */

export type JsonSchema = Record<string, unknown>;

export type McpToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

export type McpToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type McpTool<Context> = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: McpToolAnnotations;
  run(args: unknown, context: Context): Promise<McpToolResult>;
};

export type McpServerDefinition<Context> = {
  name: string;
  title: string;
  version: string;
  instructions: string;
  tools: ReadonlyArray<McpTool<Context>>;
};

export type JsonRpcId = string | number | null;
export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } };

// Newest first. A client that asks for one of these gets it; any other request is answered with the newest.
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

const failure = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Answers one JSON-RPC message. A notification (no id) and a response from the client get no answer: null.
 * A tool that fails answers a normal result with isError set; only an unknown method or tool is a protocol error.
 */
export async function handleMcpMessage<Context>(
  server: McpServerDefinition<Context>,
  message: unknown,
  context: Context,
): Promise<JsonRpcResponse | null> {
  if (!isRecord(message) || message.jsonrpc !== "2.0") return failure(null, JSON_RPC_ERRORS.invalidRequest, "Invalid JSON-RPC request");
  const hasId = Object.hasOwn(message, "id");
  const id = message.id;
  if (hasId && id !== null && typeof id !== "string" && typeof id !== "number") {
    return failure(null, JSON_RPC_ERRORS.invalidRequest, "Invalid request id");
  }
  // A response to a server request: this server sends none, so there is nothing to do.
  if (typeof message.method !== "string") return hasId ? null : failure(null, JSON_RPC_ERRORS.invalidRequest, "Missing method");
  if (!hasId) return null;
  const requestId = id as JsonRpcId;
  const params = isRecord(message.params) ? message.params : {};

  switch (message.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id: requestId,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: server.name, title: server.title, version: server.version },
          instructions: server.instructions,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id: requestId, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: requestId,
        result: {
          tools: server.tools.map(({ name, title, description, inputSchema, annotations }) => ({
            name, title, description, inputSchema, annotations: { title, ...annotations },
          })),
        },
      };
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const tool = server.tools.find((candidate) => candidate.name === name);
      if (!tool) return failure(requestId, JSON_RPC_ERRORS.invalidParams, "Unknown tool");
      if (params.arguments !== undefined && !isRecord(params.arguments)) {
        return failure(requestId, JSON_RPC_ERRORS.invalidParams, "Tool arguments must be an object");
      }
      try {
        return { jsonrpc: "2.0", id: requestId, result: await tool.run(params.arguments ?? {}, context) };
      } catch {
        // No detail: a failure message must never carry a request path or a key.
        return { jsonrpc: "2.0", id: requestId, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ httpStatus: 500, error: "internal_error", message: "The entry could not be saved; try again later." }) }] } };
      }
    }
    default:
      return failure(requestId, JSON_RPC_ERRORS.methodNotFound, "Method not found");
  }
}
