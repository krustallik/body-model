import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { TrainerCodeSchema } from "@/modules/trainer/trainer.contract";
import { codeErrorResponse, limitCodeAttempts, TRAINER_HEADERS } from "@/modules/trainer/trainer.http";
import { trainerService } from "@/modules/trainer/trainer.service";

export const dynamic = "force-dynamic";

/** Says whose code it is, so the person can check before agreeing. The code goes in the body, never in the URL. */
export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = TrainerCodeSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const limited = await limitCodeAttempts(principal.profileId);
    if (limited) return limited;
    const result = await trainerService.previewCode(principal.profileId, parsed.data.code);
    return typeof result === "string" ? codeErrorResponse(result) : Response.json(result, { headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "POST v1/profile/trainer/preview");
  }
}
