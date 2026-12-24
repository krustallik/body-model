import { internalErrorResponse } from "@/lib/http/internal-error";
import { z } from "zod";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { fibrePreferenceService } from "@/modules/calorie-diary/fibre-preference.service";

export const dynamic = "force-dynamic";
const PatchSchema = z.object({ fibreTracking: z.boolean() }).strict();
const headers = { "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const preference = await fibrePreferenceService.get(principal.profileId);
    return preference ? Response.json(preference, { headers }) : Response.json({ error: "profile_not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/profile/fibre");
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const preference = await fibrePreferenceService.setTracking(principal.profileId, parsed.data.fibreTracking);
    return preference ? Response.json(preference, { headers }) : Response.json({ error: "profile_not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "PATCH v1/profile/fibre");
  }
}
