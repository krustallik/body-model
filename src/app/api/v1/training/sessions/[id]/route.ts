import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { SessionIdParamsSchema } from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";
import { getBodyweightWeighInStatus } from "@/modules/training/bodyweight-weigh-in-gate.service";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });

  const parsed = SessionIdParamsSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const session = new URL(request.url).searchParams.get("readOnly") === "true"
      ? await trainingService.getSession(parsed.data.id, principal.profileId, { readOnly: true })
      : await trainingService.getSession(parsed.data.id, principal.profileId);
    if (!session) return Response.json({ error: "not_found" }, { status: 404 });
    const weighIn = await getBodyweightWeighInStatus(parsed.data.id, principal.profileId);
    return Response.json({ session, bodyweightWeighInCurrent: weighIn?.bodyweightWeighInCurrent ?? true });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/training/sessions/[id]");
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const principal = await getSessionPrincipal(_request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(_request)) return originRejected();

  const parsed = SessionIdParamsSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const result = await trainingService.deleteDiarySession(parsed.data.id, principal.profileId);
    return Response.json({
      deleted: true,
      matchedWorkoutId: result.matchedWorkoutId,
    });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "DELETE v1/training/sessions/[id]");
  }
}