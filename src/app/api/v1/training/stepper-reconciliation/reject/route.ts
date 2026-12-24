import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { z } from "zod";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { rejectStepperReconciliationAndPublishV1 } from "@/modules/training/stepper-reconciliation-action.service";

export const dynamic = "force-dynamic";

const RejectSchema = z.object({
  groupId: z.number().int().positive(),
});

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();

  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = RejectSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const result = await rejectStepperReconciliationAndPublishV1({
      profileId: principal.profileId,
      groupId: parsed.data.groupId,
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    return internalErrorResponse(error, "POST v1/training/stepper-reconciliation/reject");
  }
}
