import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { TrainerConnectSchema, TrainerModeSchema } from "@/modules/trainer/trainer.contract";
import { codeErrorResponse, limitCodeAttempts, TRAINER_HEADERS } from "@/modules/trainer/trainer.http";
import { trainerService } from "@/modules/trainer/trainer.service";

export const dynamic = "force-dynamic";

/** The person's own side: whether they are a trainer, and who their trainer is. */
export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const [trainerMode, trainer] = await Promise.all([trainerService.isTrainer(principal.profileId), trainerService.myTrainer(principal.profileId)]);
    return Response.json({ trainerMode, trainer }, { headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/profile/trainer", TRAINER_HEADERS);
  }
}

/** Switches the trainer mode. It opens nobody's data by itself. */
export async function PATCH(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = TrainerModeSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const saved = await trainerService.setTrainerMode(principal.profileId, parsed.data.trainerMode);
    return saved
      ? Response.json({ trainerMode: parsed.data.trainerMode }, { headers: TRAINER_HEADERS })
      : Response.json({ error: "profile_not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "PATCH v1/profile/trainer", TRAINER_HEADERS);
  }
}

/** Connects the person to the trainer who gave the code. Needs the consent the person saw. */
export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = TrainerConnectSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const limited = await limitCodeAttempts(principal.profileId);
    if (limited) return limited;
    const result = await trainerService.connect(principal.profileId, parsed.data);
    if (result !== "connected") return codeErrorResponse(result);
    return Response.json({ trainer: await trainerService.myTrainer(principal.profileId) }, { status: 201, headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "POST v1/profile/trainer", TRAINER_HEADERS);
  }
}

/** Disconnects the person's trainer. */
export async function DELETE(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  try {
    return Response.json({ disconnected: await trainerService.leaveTrainer(principal.profileId) }, { headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/profile/trainer", TRAINER_HEADERS);
  }
}
