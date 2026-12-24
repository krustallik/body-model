import { reportInternalError } from "@/lib/http/internal-error";
import { agentJson, agentPreflight, authorizeAgent, agentUnsupported } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { readJson } from "@/modules/days/day.http";
import { AgentFoodSearchBody, searchAgentCatalog } from "@/modules/food-catalog/agent-food-search";

export const dynamic = "force-dynamic";
export function OPTIONS(): Response { return agentPreflight(); }
export async function POST(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const body = await readJson(request);
  if (body instanceof Response) return agentJson({ error: "validation_error" }, 400);
  const parsed = AgentFoodSearchBody.safeParse(body);
  if (!parsed.success) return agentJson({ error: "validation_error" }, 400);
  try {
    return agentJson({ results: await searchAgentCatalog(auth.profileId, parsed.data.queries) });
  } catch (error) {
    reportInternalError(error, "POST v1/agent/food-catalog/search");
    return agentJson({ error: "internal_error" }, 500);
  }
}

const unsupported = agentUnsupported("POST, OPTIONS");
export const GET = unsupported;
export const HEAD = unsupported;
export const PUT = unsupported;
export const PATCH = unsupported;
export const DELETE = unsupported;
