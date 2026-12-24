import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { CorrectFoodProductSchema } from "@/modules/food-catalog/food-catalog.schema";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";

export const dynamic = "force-dynamic";

/** Correct the name, brand or nutrition of a product that has a barcode (or of the caller's own product). */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const { id } = await context.params;
  if (!id || id.length > 200) return Response.json({ error: "not_found" }, { status: 404 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = CorrectFoodProductSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const result = await foodCatalogService.correctProduct(principal.profileId, decodeURIComponent(id), parsed.data);
    if (result.status === "not-found") return Response.json({ error: "not_found" }, { status: 404 });
    if (result.status === "invalid") return Response.json({ error: "invalid_correction" }, { status: 422 });
    if (result.status === "not-allowed") return Response.json({ error: "not_allowed" }, { status: 403 });
    return Response.json({ product: result.product }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "PATCH v1/food-catalog/[id]");
  }
}
