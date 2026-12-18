import { z } from "zod";
import { AGENT_POLICY, AGENT_POLICY_VERSION } from "./agent-policy";
import { acceptAgentPolicy, hasAcceptedAgentPolicy } from "./agent-policy.repository";
import { issuePolicyChallenge, verifyPolicyChallenge } from "./agent-policy-challenge";
import { agentCalendarContext } from "./agent-calendar";

export async function readAgentPolicy(keyId: string) {
  return { ...AGENT_POLICY, calendar: agentCalendarContext(), accepted: await hasAcceptedAgentPolicy(keyId), challenge: issuePolicyChallenge(keyId) };
}
export async function acknowledgeAgentPolicy(keyId: string, input: unknown) {
  const parsed = z.object({ version: z.literal(AGENT_POLICY_VERSION), challenge: z.string().max(512) }).strict().safeParse(input);
  if (!parsed.success) return { status: 400, error: "invalid_policy_version" } as const;
  if (!verifyPolicyChallenge(keyId, parsed.data.challenge)) return { status: 403, error: "invalid_policy_challenge" } as const;
  if (!(await acceptAgentPolicy(keyId, parsed.data.version))) return { status: 401, error: "unauthorized" } as const;
  return { status: 200, accepted: true, version: AGENT_POLICY_VERSION } as const;
}
