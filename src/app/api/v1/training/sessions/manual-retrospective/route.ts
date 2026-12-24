import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { CreateManualRetrospectiveSchema } from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";
import { z } from "zod";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = CreateManualRetrospectiveSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const rawOperationId = request.headers.get("Idempotency-Key");
  if (rawOperationId === null) return Response.json({ error: "idempotency_key_required" }, { status: 428 });
  const operationId = z.string().uuid().safeParse(rawOperationId);
  if (!operationId.success) return Response.json({ error: "invalid_idempotency_key" }, { status: 400 });
  try {
    const result = await trainingService.createManualRetrospectiveSessionWithFirstSet(
      parsed.data,
      principal.profileId,
      operationId.data,
    );
    return Response.json({ operationId: operationId.data, state: "COMMITTED", ...result }, { status: 201 });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "POST v1/training/sessions/manual-retrospective");
  }
}
