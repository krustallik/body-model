import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";

import { readJson, validationResponse } from "@/modules/days/day.http";
import {
  ProgramIdParamsSchema,
  UpdateProgramSchema,
} from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const principal = await getSessionPrincipal(_request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = ProgramIdParamsSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const program = await trainingService.getProgram(parsed.data.id, principal.profileId);
    return program
      ? Response.json({ program })
      : Response.json({ error: "not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/training/programs/[id]");
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const routeParams = ProgramIdParamsSchema.safeParse(await params);
  if (!routeParams.success) return validationResponse(routeParams.error);

  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = UpdateProgramSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const program = await trainingService.updateProgram(routeParams.data.id, parsed.data, principal.profileId);
    return Response.json({ program });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "PATCH v1/training/programs/[id]");
  }
}