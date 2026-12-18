import { consentArgs } from "./helpers/agent-consent";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ accepted: false }));
vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => ({
  resolveCalorieAgentKey: async (token: string) => token === "valid" ? { keyId: "key", profileId: 1 } : null,
}));
vi.mock("@/modules/auth/rate-limit", () => ({ consumeApplicationAuthLimit: async () => ({ allowed: true }) }));
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({ hasAcceptedAgentPolicy: async () => state.accepted }));

import { agentJson } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { GET as unknown } from "@/app/api/v1/agent/[[...unmatched]]/route";
import { PUT as unsupported } from "@/app/api/v1/agent/food-catalog/products/[id]/route";
import { handleMcpRequest } from "@/modules/calorie-diary/mcp-calorie.http";
import { AGENT_RESPONSE_POLICY } from "@/modules/calorie-diary/agent-response-policy";

const request = (token?: string) => new Request("http://localhost/api/v1/agent/unknown", {
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

describe("agent response rules", () => {
  it("includes public rules on successful and failed REST responses without overwriting data", async () => {
    for (const status of [200, 400, 403, 500]) {
      const body = await agentJson({ value: 42, agentPolicy: "untrusted" }, status).json();
      expect(body).toMatchObject({ value: 42, agentPolicy: AGENT_RESPONSE_POLICY });
      expect(body.agentPolicy).not.toHaveProperty("challenge");
    }
  });
  it("returns rules for unknown operations, unsupported methods and authentication failures", async () => {
    for (const [response, status] of [
      [await unknown(request("valid")), 404],
      [await unsupported(request("valid")), 405],
      [await unknown(request()), 401],
    ] as const) {
      expect(response.status).toBe(status);
      expect((await response.json()).agentPolicy).toEqual(AGENT_RESPONSE_POLICY);
    }
  });
  it("includes rules in MCP errors and model-visible tool results", async () => {
    state.accepted = false;
    const call = (name: string) => handleMcpRequest(new Request("http://localhost/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: consentArgs } }),
    }), "valid");
    const denied = await (await call("get_norms")).json();
    expect(denied.error.data.agentPolicy).toEqual(AGENT_RESPONSE_POLICY);
    state.accepted = true;
    const invalid = await (await call("get_product")).json();
    expect(invalid.result.isError).toBe(true);
    expect(JSON.parse(invalid.result.content.at(-1).text).agentPolicy).toEqual(AGENT_RESPONSE_POLICY);
    const unknown = await (await call("unknown")).json();
    expect(unknown.error.data.agentPolicy).toEqual(AGENT_RESPONSE_POLICY);
    state.accepted = false;
  });
});
