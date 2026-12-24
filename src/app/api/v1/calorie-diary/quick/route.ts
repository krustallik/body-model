import { internalErrorResponse } from "@/lib/http/internal-error";
import { z } from "zod";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { DiaryQuickCreateSchema } from "@/modules/calorie-diary/calorie-diary.schema";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = DiaryQuickCreateSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const rawIdempotencyKey = request.headers.get("Idempotency-Key");
  if (rawIdempotencyKey === null) return Response.json({ error: "idempotency_key_required" }, { status: 428 });
  const idempotencyKey = z.string().uuid().safeParse(rawIdempotencyKey);
  if (!idempotencyKey.success) return Response.json({ error: "invalid_idempotency_key" }, { status: 400 });
  try {
    const entry = await calorieDiaryService.createQuick(principal.profileId, parsed.data, idempotencyKey.data);
    return Response.json({ entry }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.name === "DiaryIdempotencyConflictError") {
      return Response.json({ error: "idempotency_key_payload_mismatch" }, { status: 409 });
    }
    return internalErrorResponse(error, "POST v1/calorie-diary/quick");
  }
}
