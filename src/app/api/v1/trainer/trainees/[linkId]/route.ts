import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { TrainerLinkIdSchema } from "@/modules/trainer/trainer.contract";
import { TRAINER_HEADERS, traineeReadResponse } from "@/modules/trainer/trainer.http";
import { trainerService } from "@/modules/trainer/trainer.service";
import { trainerViewService } from "@/modules/trainer/trainer-view.service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ linkId: string }> };

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = TrainerLinkIdSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    return traineeReadResponse(await trainerViewService.trainee(principal.profileId, parsed.data.linkId));
  } catch (error) {
    return internalErrorResponse(error, "GET v1/trainer/trainees/[linkId]");
  }
}

/** The trainer stops following the trainee. The trainee's own data is not touched. */
export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const parsed = TrainerLinkIdSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const disconnected = await trainerService.removeTrainee(principal.profileId, parsed.data.linkId);
    return disconnected ? Response.json({ disconnected }, { headers: TRAINER_HEADERS }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/trainer/trainees/[linkId]");
  }
}
