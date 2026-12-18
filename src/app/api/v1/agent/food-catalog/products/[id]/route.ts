import { agentJson, agentPreflight, authorizeAgent, agentUnsupported } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { readAgentProduct, correctAgentProduct } from "@/modules/food-catalog/agent-product.service";
import { readBoundedJson } from "@/lib/http/request-body";

export const dynamic = "force-dynamic";
export function OPTIONS() { return agentPreflight(); }
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  const key = await authorizeAgent(request, resolveCalorieAgentKey);
  if (key instanceof Response) return key;
  const product = await readAgentProduct((await context.params).id);
  return product ? agentJson({ product }) : agentJson({ error: "not_found" }, 404);
}
export async function PATCH(request: Request, context: Context) {
  const key = await authorizeAgent(request, resolveCalorieAgentKey);
  if (key instanceof Response) return key;
  const body = await readBoundedJson(request, 16384);
  if (!body.ok) return agentJson({ error: "validation_error" }, 400);
  const result = await correctAgentProduct(key.profileId, (await context.params).id, body.value);
  return result.status === 200 ? agentJson({ product: result.product }) : agentJson({ error: result.error }, result.status);
}
const unsupported = agentUnsupported("GET, HEAD, PATCH, OPTIONS");
export const POST = unsupported;
export const PUT = unsupported;
export const DELETE = unsupported;
