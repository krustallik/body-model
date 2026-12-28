import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { enforceAuthRequestLimit, getAuthenticatedUser, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { prisma } from "@/lib/db/prisma";
import { finishPasswordChange } from "@/modules/account/password-change.service";
import { readAuthJson } from "@/modules/auth/http";

const bodySchema = z.object({ otp: z.string().length(6), password: z.string().min(12).max(128), revokeKeys: z.boolean().optional() }).strict();

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  if (!isTrustedOrigin(request)) return originRejected();
  const user = await getAuthenticatedUser(request.headers);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const limited = await enforceAuthRequestLimit(request, "password-change-confirm", { email: user.email, ipMax: 6 });
  if (limited) return limited;
  const body = await readAuthJson(request);
  if (body instanceof Response) return body;
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  const account = await prisma.user.findUnique({ where: { id: user.userId }, select: { emailVerified: true, profile: { select: { id: true } } } });
  if (!account?.emailVerified || !account.profile) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    await auth.api.resetPasswordEmailOTP({
      headers: request.headers,
      body: { email: user.email, otp: parsed.data.otp, password: parsed.data.password },
    });
    const keysRevoked = await finishPasswordChange({ ...user, revokeKeys: parsed.data.revokeKeys === true });
    const signOut = await auth.api.signOut({ headers: request.headers, body: {}, asResponse: true });
    const headers = new Headers({ "cache-control": "no-store" });
    for (const cookie of signOut.headers.getSetCookie()) headers.append("set-cookie", cookie);
    return Response.json({ changed: true, keysRevoked }, { headers });
  } catch (error) {
    // A wrong or expired code comes back as an APIError; anything else is a fault of the server.
    if (!isAPIError(error)) return internalErrorResponse(error, "POST account/password-change");
    return Response.json({ error: "invalid_code_or_account" }, { status: 400 });
  }
}
