import { agentJson, agentPreflight, authorizeAgent, agentUnsupported, requireAgentConsent } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { readAgentPolicy, acknowledgeAgentPolicy } from "@/modules/calorie-diary/agent-policy.service";
import { readBoundedJson } from "@/lib/http/request-body";

export const dynamic = "force-dynamic";
export function OPTIONS() { return agentPreflight(); }
export async function GET(request: Request) {
  const key = await authorizeAgent(request, resolveCalorieAgentKey, { policyBootstrap: true });
  if (key instanceof Response) return key;
  return agentJson({ ...await readAgentPolicy(key.keyId), acceptance: { method: "POST", path: "/api/v1/agent/policy" } });
}
export async function POST(request: Request) {
  const key = await authorizeAgent(request, resolveCalorieAgentKey, { policyBootstrap: true });
  if (key instanceof Response) return key;
  const consent = requireAgentConsent(request);
  if (consent) return consent;
  const body = await readBoundedJson(request, 4096);
  if (!body.ok) return agentJson({ error: "validation_error" }, 400);
  const result = await acknowledgeAgentPolicy(key.keyId, body.value);
  return agentJson(result, result.status);
}
const unsupported = agentUnsupported("GET, HEAD, POST, OPTIONS");
export const PUT = unsupported;
export const PATCH = unsupported;
export const DELETE = unsupported;
