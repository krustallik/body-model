import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { IntakeMarkInputSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { intakeMarkService } from "@/modules/calorie-diary/intake-mark.service";

export const dynamic = "force-dynamic";

/** Finished days without any food record, with their notes. */
export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ days: await intakeMarkService.daysWithoutFood(principal.profileId) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/calorie-diary/intake-mark");
  }
}

export async function PUT(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = IntakeMarkInputSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    return Response.json(await intakeMarkService.set(principal.profileId, parsed.data), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.name === "IntakeMarkDateError") {
      return Response.json({ error: "future_date" }, { status: 422 });
    }
    return internalErrorResponse(error, "PUT v1/calorie-diary/intake-mark");
  }
}
