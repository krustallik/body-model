import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";

import { readJson, validationResponse } from "@/modules/days/day.http";
import {
  CatalogExerciseIdParamsSchema,
  UpdateCatalogLoadAccountingConfigSchema,
} from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const routeParams = CatalogExerciseIdParamsSchema.safeParse(await params);
  if (!routeParams.success) return validationResponse(routeParams.error);
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = UpdateCatalogLoadAccountingConfigSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    await trainingService.updateCatalogLoadAccountingConfig(routeParams.data.id, parsed.data, principal.profileId);
    return Response.json({ ok: true });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "PATCH v1/training/exercises/[id]/load-accounting");
  }
}