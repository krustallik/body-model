import { AGENT_CONSENT_ARGUMENT, AGENT_CONSENT_HEADER } from "@/modules/calorie-diary/agent-consent";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy-version";
export const consentHeaders = { [AGENT_CONSENT_HEADER]: AGENT_POLICY_VERSION };
export const consentArgs = { [AGENT_CONSENT_ARGUMENT]: AGENT_POLICY_VERSION };
