import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { TRAINER_HEADERS } from "@/modules/trainer/trainer.http";
import { trainerService } from "@/modules/trainer/trainer.service";

export const dynamic = "force-dynamic";

/** Codes that still work. The code text itself is never returned again. */
export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ invites: await trainerService.listInvites(principal.profileId) }, { headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/trainer/invites");
  }
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  try {
    const invite = await trainerService.createInvite(principal.profileId);
    if (invite === "not_a_trainer") return Response.json({ error: invite }, { status: 403 });
    if (invite === "too_many_invites") return Response.json({ error: invite }, { status: 409 });
    return Response.json({ invite }, { status: 201, headers: TRAINER_HEADERS });
  } catch (error) {
    return internalErrorResponse(error, "POST v1/trainer/invites");
  }
}
