import { consumeApplicationAuthLimit } from "@/modules/auth/rate-limit";

// The agent authenticates with its own bearer key, never with a cookie, so any origin may call it.
export const AGENT_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, idempotency-key",
  "access-control-max-age": "600",
};
// One key, one budget: every agent route, reads and writes, shares the same per-minute limit.
export const AGENT_LIMIT_PER_MINUTE = 60;

export type AgentKey = { profileId: number; keyId: string };

export function agentJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...AGENT_CORS, "cache-control": "no-store", ...extra } });
}

export function agentPreflight(): Response {
  return new Response(null, { status: 204, headers: AGENT_CORS });
}

/**
 * The key's profile, or the refusal: the same key check and per-key limit for every agent route and method. The route
 * passes its key resolver in, so each route file visibly authenticates before it touches data.
 */
export async function authorizeAgent(request: Request, resolveKey: (token: string) => Promise<AgentKey | null>): Promise<AgentKey | Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const key = token ? await resolveKey(token) : null;
  if (!key) return agentJson({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
  const limit = await consumeApplicationAuthLimit(`bodycast:agent-calorie:${key.keyId}`, 60, AGENT_LIMIT_PER_MINUTE);
  if (!limit.allowed) return agentJson({ error: "rate_limited" }, 429, { "retry-after": String(limit.retryAfter ?? 60) });
  return key;
}
