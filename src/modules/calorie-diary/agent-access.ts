import { consumeApplicationAuthLimit } from "@/modules/auth/rate-limit";

// One key, one budget: every agent entry point (REST and the MCP connector), reads and writes, shares the same per-minute limit.
export const AGENT_LIMIT_PER_MINUTE = 60;

export type AgentKey = { profileId: number; keyId: string };
export type AgentRefusal = { status: 401 | 429; body: { error: string }; retryAfter?: number };

/** The key's profile for a presented token, or why it was refused. The limit counts only a key that resolved. */
export async function authorizeAgentToken(
  token: string,
  resolveKey: (token: string) => Promise<AgentKey | null>,
): Promise<{ key: AgentKey } | { refusal: AgentRefusal }> {
  const key = token ? await resolveKey(token) : null;
  if (!key) return { refusal: { status: 401, body: { error: "unauthorized" } } };
  const limit = await consumeApplicationAuthLimit(`bodycast:agent-calorie:${key.keyId}`, 60, AGENT_LIMIT_PER_MINUTE);
  if (!limit.allowed) return { refusal: { status: 429, body: { error: "rate_limited" }, retryAfter: limit.retryAfter ?? 60 } };
  return { key };
}
