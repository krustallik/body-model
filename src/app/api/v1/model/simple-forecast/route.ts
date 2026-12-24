import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal } from "@/modules/auth/access";
import { getSimpleWeightForecast } from "@/modules/model-forecast/simple-forecast.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await getSimpleWeightForecast(principal.profileId);
    if (!result) return Response.json({ error: "profile_not_found" }, { status: 404 });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/model/simple-forecast");
  }
}
