import { afterEach, describe, expect, it, vi } from "vitest";
import { handleMcpRequest } from "@/modules/calorie-diary/mcp-calorie.http";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy";

const state = vi.hoisted(() => ({ accepted: new Set<string>() }));
vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => ({
  resolveCalorieAgentKey: async (token: string) => token === "a" || token === "b" ? { keyId: token, profileId: 1 } : null,
}));
vi.mock("@/modules/auth/rate-limit", () => ({ consumeApplicationAuthLimit: async () => ({ allowed: true }) }));
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({
  hasAcceptedAgentPolicy: async (key: string) => state.accepted.has(key),
  acceptAgentPolicy: async (key: string) => { state.accepted.add(key); return true; },
}));
afterEach(() => { state.accepted.clear(); vi.unstubAllEnvs(); });
async function call(key: string, name: string, args: unknown = {}) {
  const request = new Request("http://localhost/mcp", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const response = await handleMcpRequest(request, key);
  return { status: response.status, body: await response.json() };
}
describe("MCP policy gate", () => {
  it("requires a signed acknowledgement for each key before other tools", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "synthetic-local-qa-secret-32-characters");
    expect((await call("a", "get_norms")).status).toBe(403);
    const policy = await call("a", "get_agent_policy");
    const data = JSON.parse(policy.body.result.content[0].text);
    expect(data.version).toBe(AGENT_POLICY_VERSION);
    const ack = { version: data.version, challenge: data.challenge };
    expect((await call("b", "accept_agent_policy", ack)).body.result.isError).toBe(true);
    expect((await call("a", "accept_agent_policy", ack)).body.result.isError).not.toBe(true);
    expect((await call("b", "get_norms")).status).toBe(403);
    expect((await call("a", "unknown_tool")).body.error.code).toBe(-32602);
  });
});