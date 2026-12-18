import { AGENT_POLICY } from "./agent-policy";

// Public instructions only. Challenges and profile data are never included here.
export const AGENT_RESPONSE_POLICY = {
  version: AGENT_POLICY.version,
  consent: AGENT_POLICY.consent,
  rules: AGENT_POLICY.rules,
  documentation: "/api/v1/agent/policy",
} as const;
