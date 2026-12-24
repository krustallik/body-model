import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { z } from "zod";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { confirmStepperReconciliationAndActivateV1 } from "@/modules/training/stepper-reconciliation-action.service";

export const dynamic = "force-dynamic";

const ConfirmSchema = z.object({
  manualWorkoutId: z.number().int().positive(),
  garminWorkoutId: z.number().int().positive(),
  /** Authorized activation only. Ordinary confirm must leave visibility unchanged. */
  activateVisibility: z.boolean().optional(),
  generationId: z.string().min(1).max(80).optional(),
});

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();

  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = ConfirmSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    // Confirm does not replay or publish Active Energy inline; the confirmed
    // workouts' changes are persisted and applied by the Training worker's
    // daily or manual recalculation, so the model is reported as stale here.
    const result = await confirmStepperReconciliationAndActivateV1({
      profileId: principal.profileId,
      manualWorkoutId: parsed.data.manualWorkoutId,
      garminWorkoutId: parsed.data.garminWorkoutId,
      activateVisibility: parsed.data.activateVisibility,
      generationId: parsed.data.generationId,
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "internal_error";
    if (message.includes("requires") || message.includes("already confirmed")) {
      return Response.json({ error: message }, { status: 409 });
    }
    return internalErrorResponse(error, "POST v1/training/stepper-reconciliation/confirm");
  }
}
