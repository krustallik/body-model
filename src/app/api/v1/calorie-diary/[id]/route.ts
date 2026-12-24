import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { DiaryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";

export const dynamic = "force-dynamic";
const idFrom = (value: string): number | null => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const id = idFrom((await context.params).id);
  if (id === null) return Response.json({ error: "not_found" }, { status: 404 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = DiaryPatchSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const entry = await calorieDiaryService.update(principal.profileId, id, parsed.data);
    return entry ? Response.json({ entry }, { headers: { "cache-control": "no-store" } }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch (error) {
    if (error instanceof Error && error.name === "DiaryQuickEntryAmountError") {
      return Response.json({ error: "quick_entry_amount_locked" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryQuickEntryOnlyError") {
      return Response.json({ error: "quick_entry_only" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryPortionAmountError") {
      return Response.json({ error: "portion_entry_amount_locked" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryPortionEntryError") {
      return Response.json({ error: "not_a_portion_entry" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryVariantEntryError") {
      return Response.json({ error: "entry_variant_locked" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryPatchConflictError") {
      return Response.json({ error: "conflicting_patch" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryCatalogPortionUnavailableError") {
      return Response.json({ error: "catalog_portion_unavailable" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryVariantUnitError") {
      return Response.json({ error: "catalog_unit_mismatch" }, { status: 422 });
    }
    if (error instanceof Error && error.name === "DiaryCatalogProductUnavailableError") {
      return Response.json({ error: "catalog_product_unavailable" }, { status: 404 });
    }
    return internalErrorResponse(error, "PATCH v1/calorie-diary/[id]");
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const id = idFrom((await context.params).id);
  if (id === null) return Response.json({ error: "not_found" }, { status: 404 });
  try {
    const deleted = await calorieDiaryService.delete(principal.profileId, id);
    return deleted ? new Response(null, { status: 204 }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/calorie-diary/[id]");
  }
}
