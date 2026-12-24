import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import {
  CreateSessionExerciseSchema,
  ReorderSessionExercisesSchema,
  SessionIdParamsSchema,
} from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Ctx): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();

  const params = SessionIdParamsSchema.safeParse(await context.params);
  if (!params.success) return validationResponse(params.error);

  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = CreateSessionExerciseSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const session = await trainingService.addSessionExercise(params.data.id, parsed.data, principal.profileId);
    return Response.json({ session }, { status: 201 });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "POST v1/training/sessions/[id]/exercises");
  }
}

export async function PATCH(request: Request, context: Ctx): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();

  const params = SessionIdParamsSchema.safeParse(await context.params);
  if (!params.success) return validationResponse(params.error);

  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = ReorderSessionExercisesSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const session = await trainingService.reorderSessionExercises(params.data.id, parsed.data, principal.profileId);
    return Response.json({ session });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "PATCH v1/training/sessions/[id]/exercises");
  }
}