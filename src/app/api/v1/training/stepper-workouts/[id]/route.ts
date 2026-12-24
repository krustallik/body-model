import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { StepperWorkoutIdParamsSchema, UpdateStepperWorkoutSchema } from "@/modules/training/stepper-workout.schema";
import { stepperWorkoutRepository } from "@/modules/training/stepper-workout.repository";
import { StepperTimeOverlapError } from "@/modules/training/training.errors";
import { stepperTimeOverlapResponse } from "@/modules/training/training.http";

export const dynamic = "force-dynamic";

async function parseId(params: Promise<{ id: string }>): Promise<number | Response> {
  const parsed = StepperWorkoutIdParamsSchema.safeParse(await params);
  return parsed.success ? parsed.data.id : validationResponse(parsed.error);
}

export async function PUT(request: Request, { params }: RouteContext<"/api/v1/training/stepper-workouts/[id]">): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();

  const id = await parseId(params);
  if (id instanceof Response) return id;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = UpdateStepperWorkoutSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const workout = await stepperWorkoutRepository.update(principal.profileId, id, parsed.data);
    return workout ? Response.json({ workout }) : Response.json({ error: "not_found_or_read_only" }, { status: 404 });
  } catch (error) {
    if (error instanceof StepperTimeOverlapError) return stepperTimeOverlapResponse(error);
    return internalErrorResponse(error, "PUT v1/training/stepper-workouts/[id]");
  }
}

export async function DELETE(_request: Request, { params }: RouteContext<"/api/v1/training/stepper-workouts/[id]">): Promise<Response> {
  const principal = await getSessionPrincipal(_request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(_request)) return originRejected();

  const id = await parseId(params);
  if (id instanceof Response) return id;
  try {
    const result = await stepperWorkoutRepository.delete(principal.profileId, id);
    return result.deleted
      ? new Response(null, {
        status: 204,
        headers: { "X-Model-Publication-Status": result.modelPublicationStatus ?? "not-run" },
      })
      : Response.json({ error: "not_found_or_read_only" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/training/stepper-workouts/[id]");
  }
}