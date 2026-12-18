import { agentPreflight, authorizeAgent, agentJson } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";

export const dynamic = "force-dynamic";
export function OPTIONS() { return agentPreflight(); }

// Unknown operations still return the current rules to the authenticated agent.
async function unknownOperation(request: Request) {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey, { policyBootstrap: true });
  if (auth instanceof Response) return auth;
  return agentJson({ error: "not_found", message: "This agent operation does not exist. Use an operation in the current rules." }, 404);
}
export const GET = unknownOperation;
export const HEAD = unknownOperation;
export const POST = unknownOperation;
export const PUT = unknownOperation;
export const PATCH = unknownOperation;
export const DELETE = unknownOperation;