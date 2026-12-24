import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { z } from "zod";
import {
  CalorieSourcePrioritySchema,
  calorieSourcePreferenceRepository,
} from "@/modules/calorie-diary/calorie-source-preference";

export const dynamic = "force-dynamic";
const PatchSchema = z.object({ calorieSourcePriority: CalorieSourcePrioritySchema }).strict();

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const preference = await calorieSourcePreferenceRepository.get(principal.profileId);
    return preference ? Response.json(preference, { headers: { "cache-control": "no-store" } })
      : Response.json({ error: "profile_not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/profile/calorie-source");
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
    if (parsed.data.calorieSourcePriority === "phone") {
      if (!(await calorieSourcePreferenceRepository.isPhoneSourceAvailable(principal.profileId))) {
        return Response.json({
          error: "phone_source_unavailable",
          message: "Phone nutrition data needs phone sync. The BodyCast diary is the source while sync is off.",
        }, { status: 409 });
      }
    }
    const preference = await calorieSourcePreferenceRepository.update(principal.profileId, parsed.data.calorieSourcePriority);
    return preference ? Response.json(preference, { headers: { "cache-control": "no-store" } })
      : Response.json({ error: "profile_not_found" }, { status: 404 });
  } catch (error) {
    return internalErrorResponse(error, "PATCH v1/profile/calorie-source");
  }
}

export async function PUT(request: Request): Promise<Response> {
  return PATCH(request);
}
