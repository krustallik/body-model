import { readBoundedJson } from "@/lib/http/request-body";
import { authorizeAgentToken } from "./agent-access";
import { resolveCalorieAgentKey } from "./calorie-agent-keys";
import { calorieMcpServer } from "./mcp-calorie-server";
import { handleMcpMessage, JSON_RPC_ERRORS, type JsonRpcResponse } from "./mcp-protocol";

// Claude calls this from Anthropic's servers, not from a browser, but a browser MCP tool may too. The key is in the path,
// so no cookie is involved and any origin may call.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "600",
};
const BASE_HEADERS = { ...CORS, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

/** A tool call is small: a few numbers and a name. Anything near this limit is not a diary request. */
export const MCP_MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 10;

const json = (body: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...BASE_HEADERS, ...extra } });

const rpcError = (status: number, code: number, message: string, extra: Record<string, string> = {}): Response =>
  json({ jsonrpc: "2.0", id: null, error: { code, message } }, status, extra);

export function mcpPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/** No server-to-client stream and no sessions: a GET or a DELETE is not served. */
export function mcpMethodNotAllowed(): Response {
  return json({ error: "method_not_allowed" }, 405, { allow: "POST, OPTIONS" });
}

/**
 * One MCP request. The agent key in the path is the whole authentication, resolved exactly as the Agent API resolves a
 * bearer key, with the same per-key limit. Nothing here logs or echoes the path.
 */
export async function handleMcpRequest(request: Request, agentKey: string, now: () => Date = () => new Date()): Promise<Response> {
  const access = await authorizeAgentToken(agentKey, resolveCalorieAgentKey);
  if ("refusal" in access) {
    const { refusal } = access;
    return json(refusal.body, refusal.status, refusal.status === 429 ? { "retry-after": String(refusal.retryAfter ?? 60) } : {});
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return rpcError(415, JSON_RPC_ERRORS.invalidRequest, "Content-Type must be application/json");
  }
  const body = await readBoundedJson(request, MCP_MAX_BODY_BYTES);
  if (!body.ok) {
    return body.reason === "payload-too-large"
      ? rpcError(413, JSON_RPC_ERRORS.invalidRequest, "Request body is too large")
      : rpcError(400, JSON_RPC_ERRORS.parse, "Invalid JSON");
  }
  const context = { profileId: access.key.profileId, now };
  const messages = Array.isArray(body.value) ? body.value : [body.value];
  if (messages.length === 0 || messages.length > MAX_BATCH) {
    return rpcError(400, JSON_RPC_ERRORS.invalidRequest, `A batch holds 1 to ${MAX_BATCH} messages`);
  }
  const answers: JsonRpcResponse[] = [];
  for (const message of messages) {
    const answer = await handleMcpMessage(calorieMcpServer, message, context);
    if (answer) answers.push(answer);
  }
  // Only notifications or client responses: accepted, nothing to say.
  if (answers.length === 0) return new Response(null, { status: 202, headers: BASE_HEADERS });
  return json(Array.isArray(body.value) ? answers : answers[0]);
}
