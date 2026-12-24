import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { NutritionGoalsInputSchema, resolveNutritionTargets } from "@/modules/calorie-diary/nutrition-goals";
import { nutritionGoalsService } from "@/modules/calorie-diary/nutrition-goals.service";

export const dynamic = "force-dynamic";

function response(goals: Awaited<ReturnType<typeof nutritionGoalsService.get>>) {
  if (!goals) return Response.json({ error: "profile_not_found" }, { status: 404 });
  return Response.json({ goals, targets: resolveNutritionTargets(goals) }, { headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return response(await nutritionGoalsService.get(principal.profileId));
  } catch (error) {
    return internalErrorResponse(error, "GET v1/profile/nutrition-goals");
  }
}

export async function PUT(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = NutritionGoalsInputSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    return response(await nutritionGoalsService.update(principal.profileId, parsed.data));
  } catch (error) {
    return internalErrorResponse(error, "PUT v1/profile/nutrition-goals");
  }
}
