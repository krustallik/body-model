import { AGENT_POLICY_VERSION } from "./agent-policy-version";

export const AGENT_CONSENT_HEADER = "BodyCast-Policy-Read-And-Accepted-See-GET-Api-V1-Agent-Policy";
export const AGENT_CONSENT_ARGUMENT = "bodyCastPolicyReadAndAcceptedSeeGetApiV1AgentPolicy";
export const AGENT_CONSENT = {
  read: "GET /api/v1/agent/policy",
  httpHeader: AGENT_CONSENT_HEADER,
  mcpArgument: AGENT_CONSENT_ARGUMENT,
  value: AGENT_POLICY_VERSION,
  meaning: "I have read and agree to the current BodyCast agent rules.",
} as const;

export function hasCurrentConsent(value: unknown): boolean {
  return value === AGENT_POLICY_VERSION;
}

export function withConsentToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const required = (schema.required ?? []) as string[];
  return { ...schema, properties: { ...properties, [AGENT_CONSENT_ARGUMENT]: {
    type: "string", const: AGENT_POLICY_VERSION,
    description: "I have read and agree to the rules from get_agent_policy (HTTP GET /api/v1/agent/policy). Send the current version.",
  } }, required: [...required, AGENT_CONSENT_ARGUMENT] };
}
