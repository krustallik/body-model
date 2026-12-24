import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { z } from "zod";
import { validationResponse } from "@/modules/days/day.http";
import { SessionIdParamsSchema } from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";
import { readBoundedJson } from "@/lib/http/request-body";

export const dynamic = "force-dynamic";
const BodySchema = z.object({ idempotencyKey: z.string().min(1).max(160).optional() }).strict();

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();

  const parsed = SessionIdParamsSchema.safeParse(await params);
  if (!parsed.success) return validationResponse(parsed.error);
  const parsedBody = await readBoundedJson(request, 1_048_576);
  if (!parsedBody.ok && parsedBody.reason === "payload-too-large") {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  const body: unknown = parsedBody.ok ? parsedBody.value : {};
  const payload = BodySchema.safeParse(body);
  if (!payload.success) return validationResponse(payload.error);
  try {
    const session = await trainingService.materializeSessionAccounting(parsed.data.id, principal.profileId, payload.data.idempotencyKey);
    return Response.json({ session });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "POST v1/training/sessions/[id]/accounting/materialize");
  }
}
