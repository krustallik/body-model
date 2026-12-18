import { describe, expect, it, vi } from "vitest";
import { AGENT_POLICY, AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy";
import { issuePolicyChallenge, verifyPolicyChallenge } from "@/modules/calorie-diary/agent-policy-challenge";
import { acknowledgeAgentPolicy } from "@/modules/calorie-diary/agent-policy.service";

const accepted = vi.hoisted(() => ({ value: true }));
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({
  hasAcceptedAgentPolicy: async () => accepted.value,
  acceptAgentPolicy: async () => accepted.value,
}));
describe("agent policy", () => {
  it("binds a signed challenge to its key, version and expiry", () => {
    const secret = "local-test-secret-with-at-least-32-characters";
    const challenge = issuePolicyChallenge("key-a", 1000, secret);
    expect(verifyPolicyChallenge("key-a", challenge, 1001, secret)).toBe(true);
    expect(verifyPolicyChallenge("key-b", challenge, 1001, secret)).toBe(false);
    expect(verifyPolicyChallenge("key-a", challenge + "x", 1001, secret)).toBe(false);
    expect(verifyPolicyChallenge("key-a", challenge, 901001, secret)).toBe(false);
    expect(verifyPolicyChallenge("key-a", challenge, 1001, secret + "x")).toBe(false);
  });
  it("documents every supported operation and forbids shared deletion", () => {
    expect(AGENT_POLICY.documentation.operations.some(op => op.method === "DELETE" && op.path.includes("food-catalog"))).toBe(false);
    expect(AGENT_POLICY.rules.join(" ")).toContain("Never remove a shared product or portion");
    expect(AGENT_POLICY.documentation.mcp).toContain("correct_product");
  });
  it("rejects malformed or outdated acknowledgements before touching storage", async () => {
    expect(await acknowledgeAgentPolicy("key-a", { version: "old", challenge: "x" })).toMatchObject({ status: 400 });
    vi.stubEnv("BETTER_AUTH_SECRET", "synthetic-local-qa-secret-32-characters");
    try { expect(await acknowledgeAgentPolicy("key-a", { version: AGENT_POLICY_VERSION, challenge: "x" })).toMatchObject({ status: 403 }); }
    finally { vi.unstubAllEnvs(); }
  });
});