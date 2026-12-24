import { z } from "zod";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { acceptCurrentConsent } from "@/modules/account/account.service";
import { getAuthenticatedUser, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readAuthJson } from "@/modules/auth/http";
import { RegistrationConsentSchema } from "@/modules/auth/registration-consent";
import { isLocalDemoMode, localDemoReadOnlyResponse } from "@/modules/demo/local-demo-mode";

const bodySchema = z.object(RegistrationConsentSchema.shape).strict();

export const dynamic = "force-dynamic";

/** Records the consent of a person who registered before it was stored, or before its text changed. */
export async function POST(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  if (!isTrustedOrigin(request)) return originRejected();
  const user = await getAuthenticatedUser(request.headers);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readAuthJson(request);
  if (body instanceof Response) return body;
  if (!bodySchema.safeParse(body).success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    return Response.json({ consent: await acceptCurrentConsent(user.userId) });
  } catch (error) {
    return internalErrorResponse(error, "POST v1/account/consent");
  }
}
