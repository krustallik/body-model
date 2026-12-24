import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { TrainerRecordIdSchema } from "@/modules/trainer/trainer.contract";
import { TRAINER_HEADERS } from "@/modules/trainer/trainer.http";
import { trainerService } from "@/modules/trainer/trainer.service";

export const dynamic = "force-dynamic";

/** Cancels an unused code of the caller. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const parsed = TrainerRecordIdSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const cancelled = await trainerService.cancelInvite(principal.profileId, parsed.data.id);
    return cancelled ? Response.json({ cancelled }, { headers: TRAINER_HEADERS }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/trainer/invites/[id]");
  }
}
