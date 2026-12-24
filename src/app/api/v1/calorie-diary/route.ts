import { internalErrorResponse } from "@/lib/http/internal-error";
import { z } from "zod";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { DiaryCreateSchema, DiaryListQuerySchema } from "@/modules/calorie-diary/calorie-diary.schema";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = DiaryListQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    return Response.json(await calorieDiaryService.list(principal.profileId, parsed.data.date), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/calorie-diary");
  }
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = DiaryCreateSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const rawIdempotencyKey = request.headers.get("Idempotency-Key");
  if (rawIdempotencyKey === null) return Response.json({ error: "idempotency_key_required" }, { status: 428 });
  const idempotencyKey = z.string().uuid().safeParse(rawIdempotencyKey);
  if (!idempotencyKey.success) return Response.json({ error: "invalid_idempotency_key" }, { status: 400 });
  try {
    const entry = await calorieDiaryService.create(principal.profileId, parsed.data, idempotencyKey.data);
    return Response.json({ entry }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.name === "FoodCatalogValuesError") return Response.json({ error: "invalid_product_values" }, { status: 422 });
    if (error instanceof Error && error.name === "DiaryIdempotencyConflictError") {
      return Response.json({ error: "idempotency_key_payload_mismatch" }, { status: 409 });
    }
    if (error instanceof Error && error.name === "DiaryCatalogProductUnavailableError") {
      return Response.json({ error: "catalog_product_unavailable" }, { status: 404 });
    }
    if (error instanceof Error && error.name === "DiaryCatalogPortionUnavailableError") {
      return Response.json({ error: "catalog_portion_unavailable" }, { status: 422 });
    }
    return internalErrorResponse(error, "POST v1/calorie-diary");
  }
}
