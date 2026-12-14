import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { agentNormsService } from "@/modules/calorie-diary/agent-norms.service";
import { agentJson, agentPreflight, authorizeAgent } from "../agent-http";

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
  try {
    return agentJson(await agentNormsService.get(auth.profileId));
  } catch {
    return agentJson({ error: "internal_error" }, 500);
  }
}
