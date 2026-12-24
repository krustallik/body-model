import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { internalErrorResponse, reportInternalError } from "@/lib/http/internal-error";
import { deleteAccount, getAccountConsent } from "@/modules/account/account.service";
import { enforceAuthRequestLimit, getAuthenticatedUser, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readAuthJson } from "@/modules/auth/http";
import { isLocalDemoMode, localDemoReadOnlyResponse } from "@/modules/demo/local-demo-mode";

const deleteSchema = z.object({ password: z.string().min(1).max(128) }).strict();

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const user = await getAuthenticatedUser(request.headers);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ consent: await getAccountConsent(user.userId) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/account");
  }
}

/** Deletes the signed-in person's own account. The password proves it is them and not someone at an open screen. */
export async function DELETE(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  if (!isTrustedOrigin(request)) return originRejected();
  const user = await getAuthenticatedUser(request.headers);
  if (!user || user.passwordChangeRequired) return Response.json({ error: "unauthorized" }, { status: 401 });
  const limited = await enforceAuthRequestLimit(request, "account-delete", { email: user.email });
  if (limited) return limited;
  const body = await readAuthJson(request);
  if (body instanceof Response) return body;
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    await auth.api.verifyPassword({ headers: request.headers, body: { password: parsed.data.password } });
  } catch (error) {
    if (isAPIError(error)) return Response.json({ error: "invalid_password" }, { status: 400 });
    return internalErrorResponse(error, "DELETE v1/account");
  }
  try {
    const outcome = await deleteAccount(user);
    if (outcome === "service-owner") return Response.json({ error: "service_owner" }, { status: 409 });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/account");
  }
  const headers = new Headers({ "cache-control": "no-store", "clear-site-data": '"cache", "storage"' });
  try {
    const signOut = await auth.api.signOut({ headers: request.headers, body: {}, asResponse: true });
    for (const cookie of signOut.headers.getSetCookie()) headers.append("set-cookie", cookie);
  } catch (error) {
    // The account and its sessions are gone; only the dead cookie stays in the browser.
    reportInternalError(error, "DELETE v1/account");
  }
  return Response.json({ deleted: true }, { headers });
}
