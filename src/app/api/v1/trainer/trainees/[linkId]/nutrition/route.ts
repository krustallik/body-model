import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { TrainerLinkIdSchema, TrainerRangeSchema } from "@/modules/trainer/trainer.contract";
import { traineeReadResponse } from "@/modules/trainer/trainer.http";
import { trainerViewService } from "@/modules/trainer/trainer-view.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ linkId: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const link = TrainerLinkIdSchema.safeParse(await params);
  if (!link.success) return validationResponse(link.error);
  const range = TrainerRangeSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!range.success) return validationResponse(range.error);
  try {
    return traineeReadResponse(await trainerViewService.nutrition(principal.profileId, link.data.linkId, range.data));
  } catch (error) {
    return internalErrorResponse(error, "GET v1/trainer/trainees/[linkId]/nutrition");
  }
}
