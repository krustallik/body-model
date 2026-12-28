import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyPassword: vi.fn(),
  prisma: {
    session: { deleteMany: vi.fn() },
    user: { findUnique: vi.fn() },
    profileApiKey: { updateMany: vi.fn() },
    $executeRaw: vi.fn(),
  },
  configured: vi.fn(),
  send: vi.fn(),
  limit: vi.fn(),
  reveal: vi.fn(),
  reportInternalError: vi.fn(),
  access: { getAuthenticatedUser: vi.fn(), enforceAuthRequestLimit: vi.fn(), isTrustedOrigin: vi.fn(), originRejected: vi.fn() },
}));

vi.mock("@/lib/auth", () => ({ auth: { api: { verifyPassword: mocks.verifyPassword } } }));
vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ AUTH_EMAIL_DAILY_LIMIT: 100, AUTH_EMAIL_RECIPIENT_DAILY_LIMIT: 5 }) }));
vi.mock("@/lib/transactional-email", () => ({ transactionalEmailConfigured: mocks.configured, sendTransactionalEmail: mocks.send }));
vi.mock("@/lib/http/internal-error", () => ({
  reportInternalError: mocks.reportInternalError,
  internalErrorResponse: () => Response.json({ error: "internal_error" }, { status: 500 }),
}));
vi.mock("@/modules/auth/rate-limit", () => ({ consumeApplicationAuthLimit: mocks.limit }));
vi.mock("@/modules/auth/email-flow", () => ({ runAuthEmailFlow: (_action: string, task: () => Promise<void>) => task() }));
vi.mock("@/modules/auth/access", () => mocks.access);
vi.mock("@/modules/calorie-diary/calorie-agent-keys", async (original) => ({
  ...await original<typeof import("@/modules/calorie-diary/calorie-agent-keys")>(), revealCalorieAgentKey: mocks.reveal,
}));

import { POST as reveal } from "@/app/api/v1/calorie-agent-keys/reveal/route";
import { finishPasswordChange } from "@/modules/account/password-change.service";
import { deviceName, notifyAboutSecurity } from "@/modules/auth/security-letter";
import { deleteExpiredSessions } from "@/modules/auth/session-cleanup";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.configured.mockReturnValue(true);
  mocks.limit.mockResolvedValue({ allowed: true, retryAfter: null });
  mocks.prisma.profileApiKey.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.$executeRaw.mockResolvedValue(1);
  mocks.access.isTrustedOrigin.mockReturnValue(true);
  mocks.access.enforceAuthRequestLimit.mockResolvedValue(null);
  mocks.access.getAuthenticatedUser.mockResolvedValue({ userId: "u1", profileId: 7, email: "person@example.invalid", passwordChangeRequired: false });
});

describe("expired sessions", () => {
  it("removes only sessions that have ended", async () => {
    mocks.prisma.session.deleteMany.mockResolvedValue({ count: 3 });
    const now = new Date("2026-12-28T12:00:00Z");
    expect(await deleteExpiredSessions(now)).toBe(3);
    expect(mocks.prisma.session.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: now } } });
  });
});

describe("letters about access", () => {
  it("names the browser and the system, and does not guess", () => {
    expect(deviceName(CHROME)).toBe("Chrome, Windows");
    expect(deviceName(IPHONE)).toBe("Safari, iPhone");
    expect(deviceName(CHROME + " Edg/156.0")).toBe("Edge, Windows");
    expect(deviceName(null)).toBe("невідомий пристрій");
  });

  it("tells about a sign-in, without the IP address", async () => {
    await notifyAboutSecurity({ email: "person@example.invalid" }, { kind: "sign-in", userAgent: CHROME });
    const letter = mocks.send.mock.calls[0]![0] as { email: string; subject: string; text: string; html: string };
    expect(letter.email).toBe("person@example.invalid");
    expect(letter.subject).toBe("BodyCast — Новий вхід");
    expect(letter.text).toContain("Chrome, Windows");
    expect(letter.html).toContain("Новий вхід");
  });

  it("finds the address for a new key and escapes its name", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ email: "person@example.invalid" });
    await notifyAboutSecurity({ userId: "u1" }, { kind: "agent-key", name: "<b>Coach</b>" });
    await notifyAboutSecurity({ userId: "u1" }, { kind: "phone-key", name: "iPhone" });
    const [agent, phone] = mocks.send.mock.calls.map(([letter]) => letter as { subject: string; html: string });
    expect(agent!.subject).toBe("BodyCast — Новий ключ ШІ");
    expect(agent!.html).toContain("&lt;b&gt;Coach");
    expect(phone!.html).toContain("телефон надсилає ваші дані");
  });

  it("stays silent without a mail service, over the person's limit, or without an address", async () => {
    mocks.configured.mockReturnValueOnce(false);
    await notifyAboutSecurity({ email: "a@example.invalid" }, { kind: "sign-in", userAgent: null });
    mocks.limit.mockResolvedValueOnce({ allowed: false, retryAfter: 60 });
    await notifyAboutSecurity({ email: "a@example.invalid" }, { kind: "sign-in", userAgent: null });
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    await notifyAboutSecurity({ userId: "gone" }, { kind: "phone-key", name: "x" });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe("after a password change", () => {
  const input = { email: "person@example.invalid", profileId: 7 };

  it("keeps the keys unless the person asked to end them", async () => {
    expect(await finishPasswordChange({ ...input, revokeKeys: false })).toBe(false);
    expect(mocks.prisma.profileApiKey.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.$executeRaw).not.toHaveBeenCalled();
    expect(mocks.send.mock.calls[0]![0].text).not.toContain("Ключі телефону та ШІ вимкнено");
  });

  it("ends the phone and AI keys of this profile only", async () => {
    expect(await finishPasswordChange({ ...input, revokeKeys: true })).toBe(true);
    expect(mocks.prisma.profileApiKey.updateMany).toHaveBeenCalledWith({
      where: { profileId: 7, revokedAt: null }, data: { revokedAt: expect.any(Date) },
    });
    expect((mocks.prisma.$executeRaw.mock.calls[0]![0] as { values: unknown[] }).values).toEqual([7]);
    expect(mocks.send.mock.calls[0]![0].text).toContain("Ключі телефону та ШІ вимкнено");
  });

  it("reports keys that could not be ended instead of failing the change", async () => {
    mocks.prisma.$executeRaw.mockRejectedValue(new Error("database is away"));
    expect(await finishPasswordChange({ ...input, revokeKeys: true })).toBe(false);
    expect(mocks.reportInternalError).toHaveBeenCalledOnce();
  });
});

describe("copying an AI key again", () => {
  const send = (body: unknown) => reveal(new Request("http://localhost/api/v1/calorie-agent-keys/reveal", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));

  it("gives the key only after the right password", async () => {
    mocks.reveal.mockResolvedValue({ status: "ok", token: "bc_agent_x.y" });
    expect((await send({ id: "k1" })).status).toBe(400);
    mocks.verifyPassword.mockRejectedValueOnce(new APIError("BAD_REQUEST", { message: "Invalid password" }));
    const wrong = await send({ id: "k1", password: "guess" });
    expect([wrong.status, (await wrong.json() as { error: string }).error]).toEqual([400, "invalid_password"]);
    expect(mocks.reveal).not.toHaveBeenCalled();

    const right = await send({ id: "k1", password: "right" });
    expect(await right.json()).toEqual({ token: "bc_agent_x.y" });
    expect(right.headers.get("cache-control")).toBe("no-store");
    expect(mocks.reveal).toHaveBeenCalledWith(7, "k1");
  });

  it("refuses a stranger, too many tries, and a fault of the server", async () => {
    mocks.access.getAuthenticatedUser.mockResolvedValueOnce(null);
    expect((await send({ id: "k1", password: "x" })).status).toBe(401);
    mocks.access.enforceAuthRequestLimit.mockResolvedValueOnce(Response.json({ error: "rate_limited" }, { status: 429 }));
    expect((await send({ id: "k1", password: "x" })).status).toBe(429);
    mocks.verifyPassword.mockRejectedValueOnce(new Error("database is away"));
    expect((await send({ id: "k1", password: "x" })).status).toBe(500);
    expect(mocks.reveal).not.toHaveBeenCalled();
  });

  it.each([["not_found", 404], ["not_copyable", 409], ["unreadable", 409]] as const)("answers %s with %i", async (status, code) => {
    mocks.reveal.mockResolvedValue({ status });
    expect((await send({ id: "k1", password: "right" })).status).toBe(code);
  });
});
