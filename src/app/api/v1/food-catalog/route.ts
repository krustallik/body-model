import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";
import { FoodBarcodeTakenError, FoodCatalogValuesError } from "@/modules/food-catalog/food-catalog.postgres";
import { CreateFoodProductSchema } from "@/modules/food-catalog/food-catalog.schema";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const query = url.searchParams.get("q") ?? url.searchParams.get("query") ?? url.searchParams.get("barcode") ?? "";
  if (query.length > 120) return Response.json({ error: "query_too_long" }, { status: 400 });
  const offsetParam = url.searchParams.get("offset") ?? "0";
  const offset = /^\d{1,4}$/.test(offsetParam) ? Number(offsetParam) : -1;
  if (offset < 0 || offset > 180) return Response.json({ error: "invalid_offset" }, { status: 400 });
  try {
    const page = await foodCatalogService.search(principal.profileId, query, 20, offset);
    return Response.json({ products: page.products, hasMore: page.hasMore }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/food-catalog");
  }
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = CreateFoodProductSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const product = await foodCatalogService.createProfileProduct(principal.profileId, parsed.data);
    return Response.json({ product }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    // One barcode, one product: the client is told which product already owns the code so it can be corrected instead.
    if (error instanceof FoodCatalogValuesError) return Response.json({ error: "invalid_product_values" }, { status: 422 });
    if (error instanceof FoodBarcodeTakenError) {
      return Response.json({ error: "barcode_taken", product: error.existing }, { status: 409, headers: { "cache-control": "no-store" } });
    }
    return internalErrorResponse(error, "POST v1/food-catalog");
  }
}
