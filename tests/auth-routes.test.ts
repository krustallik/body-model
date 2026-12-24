import { beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  authApi: {
    signInEmail: vi.fn(),
    signUpEmail: vi.fn(),
    sendVerificationOTP: vi.fn(),
    requestPasswordResetEmailOTP: vi.fn(),
    createVerificationOTP: vi.fn(),
    resetPasswordEmailOTP: vi.fn(),
    setPassword: vi.fn(),
    signOut: vi.fn(),
  },
  forwardAuthRequest: vi.fn(),
  hashPassword: vi.fn(),
  getEnv: vi.fn(),
  emailFlow: vi.fn(),
  sendEmail: vi.fn(),
  reservePublicOtpEmailQuota: vi.fn(),
  createApiKey: vi.fn(),
  listApiKeys: vi.fn(),
  rotateApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  access: {
    isTrustedOrigin: vi.fn(),
    originRejected: vi.fn(),
    enforceAuthRequestLimit: vi.fn(),
    getAuthenticatedUser: vi.fn(),
    getSessionPrincipal: vi.fn(),
  },
  prisma: {
    user: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    account: { deleteMany: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/auth", () => ({ auth: { api: routeMocks.authApi } }));
vi.mock("@/lib/db/prisma", () => ({ prisma: routeMocks.prisma }));
vi.mock("@/lib/env", () => ({ getEnv: routeMocks.getEnv }));
vi.mock("@/modules/auth/access", () => routeMocks.access);
vi.mock("@/modules/auth/email-flow", () => ({ runAuthEmailFlow: routeMocks.emailFlow }));
vi.mock("@/modules/auth/email", () => ({ sendAuthEmail: routeMocks.sendEmail }));
vi.mock("@/modules/auth/email-quota", () => ({ reservePublicOtpEmailQuota: routeMocks.reservePublicOtpEmailQuota }));
vi.mock("@/modules/auth/api-keys", () => ({
  createProfileApiKey: routeMocks.createApiKey,
  listProfileApiKeys: routeMocks.listApiKeys,
  rotateProfileApiKey: routeMocks.rotateApiKey,
  revokeProfileApiKey: routeMocks.revokeApiKey,
}));
vi.mock("better-auth/crypto", () => ({ hashPassword: routeMocks.hashPassword }));
vi.mock("better-auth/next-js", () => ({
  toNextJsHandler: () => ({ GET: vi.fn(), POST: routeMocks.forwardAuthRequest }),
}));

import { APIError } from "better-auth/api";
import { POST as login } from "@/app/api/account/login/route";
import { POST as changePassword } from "@/app/api/account/password-change/route";
import { POST as resetPassword } from "@/app/api/registration/password-reset/route";
import { REGISTRATION_CONSENT_VERSION } from "@/modules/auth/registration-consent";
import { POST as requestPasswordChange } from "@/app/api/account/password-change/request/route";
import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as requestPasswordReset } from "@/app/api/registration/password-reset/request/route";
import { POST as setRegistrationPassword } from "@/app/api/registration/password-setup/route";
import { POST as startRegistration } from "@/app/api/registration/start/route";
import { POST as resendRegistration } from "@/app/api/registration/resend/route";
import { DELETE as revokeApiKeyRoute, GET as listApiKeys, PATCH as rotateApiKeyRoute, POST as createApiKey } from "@/app/api/v1/profile/api-keys/route";

const publicAuthEnv = {
  AUTH_PROFILE_ONE_OWNER_EMAIL: "owner@example.invalid",
  AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED: "false",
  AUTH_PUBLIC_REGISTRATION_ENABLED: "true",
  AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT: 25,
  AUTH_EMAIL_DAILY_LIMIT: 250,
};

function post(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify(body),
  });
}

describe("authentication route security boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeMocks.access.isTrustedOrigin.mockReturnValue(true);
    routeMocks.access.originRejected.mockReturnValue(Response.json({ error: "origin_rejected" }, { status: 403 }));
    routeMocks.access.enforceAuthRequestLimit.mockResolvedValue(null);
    routeMocks.access.getAuthenticatedUser.mockResolvedValue(null);
    routeMocks.access.getSessionPrincipal.mockResolvedValue(null);
    routeMocks.authApi.signInEmail.mockResolvedValue(Response.json({ token: "session" }));
    routeMocks.authApi.signUpEmail.mockResolvedValue(undefined);
    routeMocks.authApi.sendVerificationOTP.mockResolvedValue(undefined);
    routeMocks.authApi.requestPasswordResetEmailOTP.mockResolvedValue(undefined);
    routeMocks.authApi.createVerificationOTP.mockResolvedValue("654321");
    routeMocks.authApi.resetPasswordEmailOTP.mockResolvedValue(undefined);
    routeMocks.authApi.setPassword.mockResolvedValue({ status: true });
    routeMocks.authApi.signOut.mockResolvedValue(new Response(null, { status: 200 }));
    routeMocks.forwardAuthRequest.mockResolvedValue(Response.json({ ok: true }));
    routeMocks.hashPassword.mockResolvedValue("dummy-hash");
    routeMocks.getEnv.mockReturnValue(publicAuthEnv);
    routeMocks.emailFlow.mockImplementation(async (_purpose: string, run: () => Promise<unknown>) => {
      try { await run(); } catch { /* public acknowledgement remains generic */ }
    });
    routeMocks.sendEmail.mockResolvedValue(undefined);
    routeMocks.reservePublicOtpEmailQuota.mockResolvedValue(undefined);
    routeMocks.createApiKey.mockResolvedValue({ id: "key-1", token: "secret-once" });
    routeMocks.listApiKeys.mockResolvedValue([]);
    routeMocks.rotateApiKey.mockResolvedValue(null);
    routeMocks.revokeApiKey.mockResolvedValue(false);
    routeMocks.prisma.user.findUnique.mockResolvedValue(null);
    routeMocks.prisma.user.create.mockResolvedValue({ id: "pending-user" });
    routeMocks.prisma.account.deleteMany.mockResolvedValue({ count: 0 });
    routeMocks.prisma.account.findFirst.mockResolvedValue(null);
  });

  it("rejects unverified login without calling Better Auth and normalizes verified login", async () => {
    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({ emailVerified: false, profile: null });
    const unverified = await login(post("/api/account/login", {
      email: "  person@example.invalid ", password: "temporary-password",
    }));

    expect(unverified.status).toBe(400);
    expect(await unverified.json()).toEqual({ error: "invalid_credentials" });
    expect(routeMocks.hashPassword).toHaveBeenCalledWith("temporary-password");
    expect(routeMocks.authApi.signInEmail).not.toHaveBeenCalled();

    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({ emailVerified: true, profile: { id: 23 } });
    const verified = await login(post("/api/account/login", {
      email: " Person@Example.Invalid ", password: "correct-password",
    }));

    expect(verified.status).toBe(200);
    expect(routeMocks.authApi.signInEmail).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: "person@example.invalid", password: "correct-password" },
      asResponse: true,
    }));
  });

  it("limits the tries at one account from all addresses together", async () => {
    const limited = Response.json({ error: "rate_limited" }, { status: 429 });
    routeMocks.access.enforceAuthRequestLimit.mockImplementation(async (_request: Request, action: string) => action === "password-login-account" ? limited : null);
    const response = await login(post("/api/account/login", { email: "Person@Example.Invalid", password: "guess" }));

    expect(response.status).toBe(429);
    const [, , options] = routeMocks.access.enforceAuthRequestLimit.mock.lastCall!;
    expect(options).toMatchObject({ email: "person@example.invalid", emailMax: 60, emailWindowSeconds: 3_600 });
    expect(options).not.toHaveProperty("emailPerIp");
    expect(routeMocks.authApi.signInEmail).not.toHaveBeenCalled();
  });

  it("tells a wrong code from a fault of the server when a password is changed", async () => {
    routeMocks.prisma.user.findUnique.mockResolvedValue({ id: "user-23", emailVerified: true, profile: { id: 23 } });
    routeMocks.access.getAuthenticatedUser.mockResolvedValue({ userId: "user-23", profileId: 23, email: "person@example.invalid", passwordChangeRequired: false });
    const bodies = { otp: "123456", password: "a-long-new-password" };
    const send = () => Promise.all([
      resetPassword(post("/api/registration/password-reset", { email: "person@example.invalid", ...bodies })),
      changePassword(post("/api/account/password-change", bodies)),
    ]);

    routeMocks.authApi.resetPasswordEmailOTP.mockRejectedValue(new APIError("BAD_REQUEST", { message: "Invalid OTP" }));
    expect((await send()).map(({ status }) => status)).toEqual([400, 400]);
    routeMocks.authApi.resetPasswordEmailOTP.mockRejectedValue(new Error("database is away"));
    expect((await send()).map(({ status }) => status)).toEqual([500, 500]);
    routeMocks.authApi.resetPasswordEmailOTP.mockReset();
  });

  it("refuses to start registration without the accepted consent", async () => {
    const response = await startRegistration(post("/api/registration/start", {
      email: "no-consent@example.invalid", name: "No Consent",
    }));

    expect(response.status).toBe(400);
  });

  it("starts public registration without a credential and re-proves pending registrations", async () => {
    const created = await startRegistration(post("/api/registration/start", {
      email: " New.User@Example.Invalid ", name: "New User", consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION,
    }));

    expect(created.status).toBe(202);
    expect(await created.json()).toEqual({ requestReceived: true });
    expect(routeMocks.prisma.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: "new.user@example.invalid", name: "New User", emailVerified: false,
        consents: { create: { version: REGISTRATION_CONSENT_VERSION } } }),
    });
    expect(routeMocks.authApi.sendVerificationOTP).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: "new.user@example.invalid", type: "email-verification" },
    }));
    expect(routeMocks.authApi.signUpEmail).not.toHaveBeenCalled();
    expect(routeMocks.reservePublicOtpEmailQuota).toHaveBeenCalledTimes(1);

    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({
      id: "pending-1", emailVerified: false, profile: null,
    });
    const retried = await startRegistration(post("/api/registration/start", {
      email: "new.user@example.invalid", name: "Ignored replacement name", consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION,
    }));

    expect(retried.status).toBe(202);
    expect(routeMocks.authApi.sendVerificationOTP).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: "new.user@example.invalid", type: "email-verification" },
    }));
    expect(routeMocks.prisma.account.deleteMany).toHaveBeenCalledWith({
      where: { userId: "pending-1", providerId: "credential" },
    });
    // An address confirmed without a Profile is confirmed anew: only that step creates the Profile.
    expect(routeMocks.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "pending-1", emailVerified: true, profile: { is: null } }, data: { emailVerified: false },
    });
    expect(routeMocks.authApi.signUpEmail).not.toHaveBeenCalled();
    expect(routeMocks.reservePublicOtpEmailQuota).toHaveBeenCalledTimes(2);
  });

  it("resends signup OTP without creating a password credential", async () => {
    const response = await resendRegistration(post("/api/registration/resend", {
      email: "new.user@example.invalid", name: "New User", consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION,
    }));

    expect(response.status).toBe(202);
    expect(routeMocks.prisma.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: "new.user@example.invalid", emailVerified: false }),
    });
    expect(routeMocks.authApi.sendVerificationOTP).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: "new.user@example.invalid", type: "email-verification" },
    }));
    expect(routeMocks.authApi.signUpEmail).not.toHaveBeenCalled();
  });

  it("sets the initial password through the verified session without a second OTP", async () => {
    routeMocks.access.getAuthenticatedUser.mockResolvedValueOnce({
      userId: "user-23", profileId: 23, email: "person@example.invalid", passwordChangeRequired: false,
    });

    const response = await setRegistrationPassword(post("/api/registration/password-setup", {
      password: "long-initial-password-123",
    }));

    expect(response.status).toBe(200);
    expect(routeMocks.authApi.setPassword).toHaveBeenCalledWith(expect.objectContaining({
      body: { newPassword: "long-initial-password-123" },
    }));
    expect(routeMocks.authApi.resetPasswordEmailOTP).not.toHaveBeenCalled();
  });

  it("keeps Profile 1 forced password replacement out of public initial-password setup", async () => {
    routeMocks.access.getAuthenticatedUser.mockResolvedValueOnce({
      userId: "owner-user", profileId: 1, email: "owner@example.invalid", passwordChangeRequired: true,
    });

    const response = await setRegistrationPassword(post("/api/registration/password-setup", {
      password: "long-owner-password-123",
    }));

    expect(response.status).toBe(409);
    expect(routeMocks.authApi.setPassword).not.toHaveBeenCalled();
  });

  it("keeps public registration generic when its abuse budget is exhausted", async () => {
    routeMocks.reservePublicOtpEmailQuota.mockRejectedValueOnce(new Error("quota exhausted"));
    const response = await startRegistration(post("/api/registration/start", {
      email: "budget@example.invalid", name: "Budget User", consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION,
    }));

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ requestReceived: true });
    expect(routeMocks.authApi.signUpEmail).not.toHaveBeenCalled();
  });

  it("keeps password-reset requests enumeration-safe", async () => {
    const unknown = await requestPasswordReset(post("/api/registration/password-reset/request", {
      email: "missing@example.invalid",
    }));
    expect(unknown.status).toBe(202);
    expect(await unknown.json()).toEqual({ requestReceived: true });
    expect(routeMocks.authApi.requestPasswordResetEmailOTP).not.toHaveBeenCalled();
    expect(routeMocks.reservePublicOtpEmailQuota).not.toHaveBeenCalled();

    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({
      emailVerified: true, profile: { id: 23 },
    });
    const known = await requestPasswordReset(post("/api/registration/password-reset/request", {
      email: " PERSON@EXAMPLE.INVALID ",
    }));
    expect(known.status).toBe(202);
    expect(await known.json()).toEqual({ requestReceived: true });
    expect(routeMocks.reservePublicOtpEmailQuota).toHaveBeenCalledOnce();
    expect(routeMocks.authApi.requestPasswordResetEmailOTP).toHaveBeenCalledWith({
      headers: expect.any(Headers), body: { email: "person@example.invalid" },
    });
  });

  it("keeps reset responses generic when its shared public OTP budget is exhausted", async () => {
    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({
      emailVerified: true, profile: { id: 23 },
    });
    routeMocks.reservePublicOtpEmailQuota.mockRejectedValueOnce(new Error("quota exhausted"));

    const response = await requestPasswordReset(post("/api/registration/password-reset/request", {
      email: "person@example.invalid",
    }));

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ requestReceived: true });
    expect(routeMocks.authApi.requestPasswordResetEmailOTP).not.toHaveBeenCalled();
  });

  it("does not require the public OTP subquota for resets while public signup is disabled", async () => {
    routeMocks.getEnv.mockReturnValue({ ...publicAuthEnv, AUTH_PUBLIC_REGISTRATION_ENABLED: "false" });
    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({
      emailVerified: true, profile: { id: 23 },
    });

    const response = await requestPasswordReset(post("/api/registration/password-reset/request", {
      email: "person@example.invalid",
    }));

    expect(response.status).toBe(202);
    expect(routeMocks.reservePublicOtpEmailQuota).not.toHaveBeenCalled();
    expect(routeMocks.authApi.requestPasswordResetEmailOTP).toHaveBeenCalledOnce();
  });

  it("requires an authenticated, provisioned profile for OTP password change", async () => {
    const anonymous = await requestPasswordChange(post("/api/account/password-change/request", {}));
    expect(anonymous.status).toBe(401);
    expect(routeMocks.authApi.createVerificationOTP).not.toHaveBeenCalled();

    routeMocks.access.getAuthenticatedUser.mockResolvedValueOnce({
      userId: "user-23", profileId: 23, email: "person@example.invalid", passwordChangeRequired: false,
    });
    routeMocks.prisma.user.findUnique.mockResolvedValueOnce({ emailVerified: true, profile: { id: 23 } });
    const accepted = await requestPasswordChange(post("/api/account/password-change/request", {}));

    expect(accepted.status).toBe(202);
    expect(routeMocks.authApi.createVerificationOTP).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: "person@example.invalid", type: "forget-password" },
    }));
    expect(routeMocks.sendEmail).toHaveBeenCalledWith({
      email: "person@example.invalid", code: "654321", purpose: "change",
    });
  });

  it("keeps Better Auth forwarding request-size bounded", async () => {
    const accepted = await authPost(post("/api/auth/sign-in/email", { email: "person@example.invalid" }));
    expect(accepted.status).toBe(200);
    expect(routeMocks.forwardAuthRequest).toHaveBeenCalledTimes(1);
    const forwardedRequest = routeMocks.forwardAuthRequest.mock.calls[0]?.[0] as Request;
    expect(forwardedRequest.headers.has("content-length")).toBe(false);
    expect(await forwardedRequest.json()).toEqual({ email: "person@example.invalid" });

    const oversized = await authPost(new Request("http://localhost/api/auth/sign-up/email", {
      method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(17 * 1024),
    }));
    expect(oversized.status).toBe(413);
    expect(routeMocks.forwardAuthRequest).toHaveBeenCalledTimes(1);
  });

  it("derives API-key scope from the authenticated profile and rejects caller-supplied scope", async () => {
    routeMocks.access.getSessionPrincipal.mockResolvedValue({ profileId: 23, userId: "user-23", method: "session" });
    routeMocks.listApiKeys.mockResolvedValue([{ id: "key-1", name: "Laptop" }]);
    const listed = await listApiKeys(new Request("http://localhost/api/v1/profile/api-keys"));
    expect(listed.status).toBe(200);
    expect(routeMocks.listApiKeys).toHaveBeenCalledWith(23);
    expect(listed.headers.get("cache-control")).toBe("no-store");

    const spoofed = await createApiKey(post("/api/v1/profile/api-keys", { name: "Other profile", profileId: 1 }));
    expect(spoofed.status).toBe(400);
    expect(routeMocks.createApiKey).not.toHaveBeenCalled();

    const created = await createApiKey(post("/api/v1/profile/api-keys", { name: "Personal laptop" }));
    expect(created.status).toBe(201);
    expect(routeMocks.createApiKey).toHaveBeenCalledWith(23, "Personal laptop");
  });

  it("rejects chunked API-key mutations over one MiB before parsing", async () => {
    routeMocks.access.getSessionPrincipal.mockResolvedValue({ profileId: 23, userId: "user-23", method: "session" });
    const oversized = (path: string, method: string) => new Request(`http://localhost${path}`, {
      method,
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(1_048_577)); } }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const responses = await Promise.all([
      createApiKey(oversized("/api/v1/profile/api-keys", "POST")),
      rotateApiKeyRoute(oversized("/api/v1/profile/api-keys", "PATCH")),
      revokeApiKeyRoute(oversized("/api/v1/profile/api-keys", "DELETE")),
    ]);

    expect(responses.map((response) => response.status)).toEqual([413, 413, 413]);
    expect(routeMocks.createApiKey).not.toHaveBeenCalled();
    expect(routeMocks.rotateApiKey).not.toHaveBeenCalled();
    expect(routeMocks.revokeApiKey).not.toHaveBeenCalled();
  });
});
