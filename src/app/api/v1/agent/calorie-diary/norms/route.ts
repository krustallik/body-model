import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { agentOperations } from "@/modules/calorie-diary/agent-operations";
import { agentJson, agentPreflight, authorizeAgent, agentUnsupported } from "../agent-http";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return agentPreflight();
}

/**
 * The key owner's daily norms: calorie, protein, fat and carb goals as the owner set them, and the fibre norm computed from
 * their profile. Fibre is always included, whatever the owner's own fibre switch says. Read-only.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const outcome = await agentOperations.norms(auth.profileId);
  return agentJson(outcome.body, outcome.status);
}

const unsupported = agentUnsupported("GET, HEAD, OPTIONS");
export const POST = unsupported;
export const PUT = unsupported;
export const PATCH = unsupported;
export const DELETE = unsupported;
