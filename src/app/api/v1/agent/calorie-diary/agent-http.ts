import { AGENT_CONSENT, AGENT_CONSENT_HEADER, hasCurrentConsent } from "@/modules/calorie-diary/agent-consent";
import { hasAcceptedAgentPolicy } from "@/modules/calorie-diary/agent-policy.repository";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy";
import { withAgentErrorMessage } from "@/modules/calorie-diary/agent-error";
import { AGENT_LIMIT_PER_MINUTE, authorizeAgentToken, type AgentKey } from "@/modules/calorie-diary/agent-access";
import { AGENT_RESPONSE_POLICY } from "@/modules/calorie-diary/agent-response-policy";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";

// The agent authenticates with its own bearer key, never with a cookie, so any origin may call it.
export const AGENT_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": ["authorization", "content-type", "idempotency-key", AGENT_CONSENT_HEADER].join(", "),
  "access-control-max-age": "600",
};
export { AGENT_LIMIT_PER_MINUTE };
export type { AgentKey };

export function agentJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  const message = withAgentErrorMessage(body);
  const payload = typeof message === "object" && message !== null && !Array.isArray(message)
    ? { ...message, agentPolicy: AGENT_RESPONSE_POLICY } : { data: message, agentPolicy: AGENT_RESPONSE_POLICY };
  return Response.json(payload, { status, headers: { ...AGENT_CORS, "cache-control": "no-store", ...extra } });
}

/** Reject unsupported routes and methods without performing any diary operation. */
export function agentUnsupported(allow?: string) {
  return async (request: Request): Promise<Response> => {
    const auth = await authorizeAgent(request, resolveCalorieAgentKey, { policyBootstrap: true });
    if (auth instanceof Response) return auth;
    return allow
      ? agentJson({ error: "method_not_allowed" }, 405, { allow })
      : agentJson({ error: "not_found", message: "This agent operation does not exist. Use an operation in the current rules." }, 404);
  };
}

export async function agentJsonErrorResponse(response: Response): Promise<Response> {
  return agentJson(await response.json(), response.status, Object.fromEntries(response.headers));
}

export function agentPreflight(): Response {
  return new Response(null, { status: 204, headers: AGENT_CORS });
}

export function requireAgentConsent(request: Request): Response | null {
  return hasCurrentConsent(request.headers.get(AGENT_CONSENT_HEADER)) ? null : agentJson({
    error: "policy_consent_required", message: "Read the rules and send the current consent header.",
    consent: AGENT_CONSENT,
  }, 403);
}

/**
 * The key's profile, or the refusal: the same key check and per-key limit for every agent route and method. The route
 * passes its key resolver in, so each route file visibly authenticates before it touches data.
 */
export async function authorizeAgent(request: Request, resolveKey: (token: string) => Promise<AgentKey | null>, options: { policyBootstrap?: boolean } = {}): Promise<AgentKey | Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const result = await authorizeAgentToken(token, resolveKey);
  if ("key" in result) {
    if (!options.policyBootstrap && !(await hasAcceptedAgentPolicy(result.key.keyId))) {
      return agentJson({ error: "policy_acceptance_required", version: AGENT_POLICY_VERSION, policy: "/api/v1/agent/policy", message: "Read and accept the current agent rules before using this operation." }, 403);
    }
    if (!options.policyBootstrap) {
      const refusal = requireAgentConsent(request);
      if (refusal) return refusal;
    }
    return result.key;
  }
  const { refusal } = result;
  return agentJson(refusal.body, refusal.status, refusal.status === 401 ? { "www-authenticate": "Bearer" } : { "retry-after": String(refusal.retryAfter ?? 60) });
}
