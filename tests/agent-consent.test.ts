import { describe, expect, it, vi } from "vitest";
import { AGENT_CONSENT, AGENT_CONSENT_HEADER } from "@/modules/calorie-diary/agent-consent";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy-version";
import { authorizeAgent, agentPreflight } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { POST as acceptPolicy } from "@/app/api/v1/agent/policy/route";

vi.mock("@/modules/auth/rate-limit", () => ({ consumeApplicationAuthLimit: async () => ({ allowed: true }) }));
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({ hasAcceptedAgentPolicy: async () => true }));
vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => ({
  resolveCalorieAgentKey: async () => ({ keyId: "key", profileId: 1 }),
}));
const resolveKey = async () => ({ keyId: "key", profileId: 1 });
function request(method: string, consent?: string) {
  return new Request("http://localhost/api/v1/agent/policy", { method, headers: {
    authorization: "Bearer token", ...(consent === undefined ? {} : { [AGENT_CONSENT_HEADER]: consent }),
  }, ...(method === "POST" ? { body: "{}" } : {}) });
}
describe("per-request agent consent", () => {
  it.each(["GET", "POST", "PATCH", "DELETE"])("requires current consent for %s", async method => {
    for (const value of [undefined, "old", "true"]) {
      const result = await authorizeAgent(request(method, value), resolveKey);
      expect(result).toBeInstanceOf(Response);
      expect((result as Response).status).toBe(403);
      expect(await (result as Response).json()).toMatchObject({ error: "policy_consent_required", consent: AGENT_CONSENT });
    }
    expect(await authorizeAgent(request(method, AGENT_POLICY_VERSION), resolveKey)).toEqual({ keyId: "key", profileId: 1 });
  });
  it("allows bootstrap reads but requires consent on policy acceptance", async () => {
    expect(await authorizeAgent(request("GET"), resolveKey, { policyBootstrap: true })).toEqual({ keyId: "key", profileId: 1 });
    expect((await acceptPolicy(request("POST"))).status).toBe(403);
    expect((await acceptPolicy(request("POST", "old"))).status).toBe(403);
    expect((await acceptPolicy(request("POST", AGENT_POLICY_VERSION))).status).toBe(400);
    expect(agentPreflight().headers.get("access-control-allow-headers")?.toLowerCase()).toContain(AGENT_CONSENT_HEADER.toLowerCase());
  });
});
