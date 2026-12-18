import { readBoundedJson } from "@/lib/http/request-body";
import { AGENT_CONSENT, AGENT_CONSENT_ARGUMENT, hasCurrentConsent } from "./agent-consent";
import { authorizeAgentToken } from "./agent-access";
import { hasAcceptedAgentPolicy } from "./agent-policy.repository";
import { AGENT_POLICY_VERSION } from "./agent-policy";
import { AGENT_RESPONSE_POLICY } from "./agent-response-policy";
import { resolveCalorieAgentKey } from "./calorie-agent-keys";
import { calorieMcpServer } from "./mcp-calorie-server";
import { handleMcpMessage, JSON_RPC_ERRORS } from "./mcp-protocol";

// Claude calls this from Anthropic's servers, not from a browser, so there is no CORS: a web page that learned the URL
// cannot read the diary through a visitor's browser.
const BASE_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

/** A tool call is small: a few numbers and a name. Anything near this limit is not a diary request. */
export const MCP_MAX_BODY_BYTES = 64 * 1024;

function withResponsePolicy(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
  const value = body as Record<string, unknown>;
  if (value.jsonrpc === "2.0" && typeof value.error === "object" && value.error !== null) {
    const error = value.error as Record<string, unknown>;
    const data = typeof error.data === "object" && error.data !== null ? error.data : {};
    return { ...value, error: { ...error, data: { ...data, agentPolicy: AGENT_RESPONSE_POLICY } } };
  }
  if (value.jsonrpc === "2.0" && typeof value.result === "object" && value.result !== null) {
    const result = value.result as Record<string, unknown>;
    // Tool text is visible to the model even when a client ignores MCP metadata.
    const content = Array.isArray(result.content)
      ? [...result.content, { type: "text", text: JSON.stringify({ agentPolicy: AGENT_RESPONSE_POLICY }) }]
      : undefined;
    return { ...value, result: { ...result, ...(content ? { content } : {}), _meta: { ...((result._meta as object | undefined) ?? {}), "bodycast/agentPolicy": AGENT_RESPONSE_POLICY } } };
  }
  return { ...value, agentPolicy: AGENT_RESPONSE_POLICY };
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  Response.json(withResponsePolicy(body), { status, headers: { ...BASE_HEADERS, ...extra } });

const rpcError = (status: number, code: number, message: string, extra: Record<string, string> = {}): Response =>
  json({ jsonrpc: "2.0", id: null, error: { code, message } }, status, extra);

/** No cross-origin use: the preflight is refused. */
export function mcpPreflight(): Response {
  return new Response(null, { status: 405, headers: { ...BASE_HEADERS, allow: "POST" } });
}

/** No server-to-client stream and no sessions: a GET or a DELETE is not served. */
export function mcpMethodNotAllowed(): Response {
  return json({ error: "method_not_allowed", message: "This method is not allowed; use POST." }, 405, { allow: "POST" });
}

/**
 * One MCP request. The agent key in the path is the whole authentication, resolved exactly as the Agent API resolves a
 * bearer key, with the same per-key limit. Nothing here logs or echoes the path.
 */
export async function handleMcpRequest(request: Request, agentKey: string, now: () => Date = () => new Date()): Promise<Response> {
  const access = await authorizeAgentToken(agentKey, resolveCalorieAgentKey);
  if ("refusal" in access) {
    const { refusal } = access;
    // HTTP 401 / 429 as the spec and Claude expect, with a JSON-RPC error body so a client that parses it finds an error.
    return rpcError(refusal.status, refusal.status === 401 ? -32001 : -32002, refusal.body.error, refusal.status === 429 ? { "retry-after": String(refusal.retryAfter ?? 60) } : {});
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
  const context = { profileId: access.key.profileId, keyId: access.key.keyId, now };
  // One message per request, so one request is one use of the per-key budget. JSON-RPC batches were removed from the
  // protocol in 2025-06-18, and a batch would let one budget token run many writes.
  if (Array.isArray(body.value)) return rpcError(400, JSON_RPC_ERRORS.invalidRequest, "Batches are not supported: send one message per request");
  let message = body.value;
  if (typeof message === "object" && message !== null && "method" in message && message.method === "tools/call") {
    const params = "params" in message && typeof message.params === "object" && message.params !== null ? message.params : null;
    const name = params && "name" in params ? params.name : null;
    if (name !== "get_agent_policy" && name !== "accept_agent_policy" && !(await hasAcceptedAgentPolicy(access.key.keyId))) {
      return rpcError(403, -32003, `Read and accept agent policy ${AGENT_POLICY_VERSION} first.`);
    }
    if (name !== "get_agent_policy") {
      const args = params && "arguments" in params && typeof params.arguments === "object" && params.arguments !== null && !Array.isArray(params.arguments)
        ? params.arguments as Record<string, unknown> : {};
      if (!hasCurrentConsent(args[AGENT_CONSENT_ARGUMENT])) {
        return json({ jsonrpc: "2.0", id: typeof message === "object" && message !== null && "id" in message ? message.id : null,
          error: { code: -32004, message: "Read the rules and provide the current consent argument.", data: { consent: AGENT_CONSENT } } }, 403);
      }
      const { [AGENT_CONSENT_ARGUMENT]: _consent, ...toolArgs } = args;
      message = { ...message, params: { ...params, arguments: toolArgs } };
    }
  }
  const answer = await handleMcpMessage(calorieMcpServer, message, context);
  // A notification or a client response: accepted, nothing to say.
  if (!answer) return new Response(null, { status: 202, headers: BASE_HEADERS });
  return json(answer);
}
