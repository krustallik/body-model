import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal } from "@/modules/auth/access";
import { TRAINER_HEADERS } from "@/modules/trainer/trainer.http";
import { trainerService } from "@/modules/trainer/trainer.service";
import { trainerViewService } from "@/modules/trainer/trainer-view.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    if (!await trainerService.isTrainer(principal.profileId)) return Response.json({ error: "not_a_trainer" }, { status: 403 });
    return Response.json({ trainees: await trainerViewService.list(principal.profileId) }, { headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/trainer/trainees");
  }
}
