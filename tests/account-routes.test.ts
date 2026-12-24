import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyPassword: vi.fn(), signOut: vi.fn(), getEnv: vi.fn(), reportInternalError: vi.fn(),
  access: { isTrustedOrigin: vi.fn(), originRejected: vi.fn(), enforceAuthRequestLimit: vi.fn(), getAuthenticatedUser: vi.fn() },
  repository: { findAccount: vi.fn(), saveConsent: vi.fn(), readExportPage: vi.fn(), deleteAccountData: vi.fn() },
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { verifyPassword: mocks.verifyPassword, signOut: mocks.signOut } } }));
vi.mock("@/lib/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/http/internal-error", () => ({
  reportInternalError: mocks.reportInternalError,
  internalErrorResponse: (error: unknown, route: string) => { mocks.reportInternalError(error, route); return Response.json({ error: "internal_error" }, { status: 500 }); },
}));
vi.mock("@/modules/auth/access", () => mocks.access);
vi.mock("@/modules/account/account-data.repository", () => mocks.repository);

import { APIError } from "better-auth/api";
import { DELETE, GET } from "@/app/api/v1/account/route";
import { POST as acceptConsent } from "@/app/api/v1/account/consent/route";
import { GET as download } from "@/app/api/v1/account/export/route";
import { REGISTRATION_CONSENT_VERSION } from "@/modules/auth/registration-consent";

const user = { userId: "u7", email: "person@example.test", profileId: 7, passwordChangeRequired: false };
const request = (method: string, body?: unknown) => new Request("http://localhost/api/v1/account", {
  method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const consentBody = { consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.isTrustedOrigin.mockReturnValue(true);
  mocks.access.originRejected.mockImplementation(() => Response.json({ error: "origin_rejected" }, { status: 403 }));
  mocks.access.enforceAuthRequestLimit.mockResolvedValue(null);
  mocks.access.getAuthenticatedUser.mockResolvedValue(user);
  mocks.getEnv.mockReturnValue({ AUTH_PROFILE_ONE_OWNER_EMAIL: "Owner@example.test" });
  mocks.repository.findAccount.mockResolvedValue({ email: user.email, name: "Person", createdAt: new Date("2026-01-02T03:04:05Z"), consents: [] });
  mocks.repository.readExportPage.mockResolvedValue([]);
  mocks.signOut.mockResolvedValue(new Response(null, { headers: { "set-cookie": "session=; Max-Age=0" } }));
});

describe("account routes", () => {
  it("answer 401 without a session", async () => {
    mocks.access.getAuthenticatedUser.mockResolvedValue(null);
    const answers = await Promise.all([GET(request("GET")), DELETE(request("DELETE", {})), acceptConsent(request("POST", {})), download(request("GET"))]);
    expect(answers.map(({ status }) => status)).toEqual([401, 401, 401, 401]);
    expect(mocks.repository.deleteAccountData).not.toHaveBeenCalled();
  });

  it("refuse a change that another site sends", async () => {
    mocks.access.isTrustedOrigin.mockReturnValue(false);
    expect((await DELETE(request("DELETE", { password: "right" }))).status).toBe(403);
    expect((await acceptConsent(request("POST", consentBody))).status).toBe(403);
    expect(mocks.repository.deleteAccountData).not.toHaveBeenCalled();
    expect(mocks.repository.saveConsent).not.toHaveBeenCalled();
  });

  it("delete the account only with the right password, then sign out", async () => {
    mocks.verifyPassword.mockRejectedValueOnce(new APIError("BAD_REQUEST", { message: "Invalid password" }));
    const wrong = await DELETE(request("DELETE", { password: "wrong" }));
    expect([wrong.status, await wrong.json()]).toEqual([400, { error: "invalid_password" }]);
    expect(mocks.repository.deleteAccountData).not.toHaveBeenCalled();

    const done = await DELETE(request("DELETE", { password: "right" }));
    expect([done.status, await done.json()]).toEqual([200, { deleted: true }]);
    expect(mocks.repository.deleteAccountData).toHaveBeenCalledExactlyOnceWith(user);
    expect(done.headers.getSetCookie()).toEqual(["session=; Max-Age=0"]);
  });

  it("stop after too many password tries", async () => {
    mocks.access.enforceAuthRequestLimit.mockResolvedValue(Response.json({ error: "rate_limited" }, { status: 429 }));
    expect((await DELETE(request("DELETE", { password: "right" }))).status).toBe(429);
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
  });

  it("keep the account of the service owner", async () => {
    mocks.access.getAuthenticatedUser.mockResolvedValue({ ...user, email: "owner@example.test" });
    const response = await DELETE(request("DELETE", { password: "right" }));
    expect([response.status, await response.json()]).toEqual([409, { error: "service_owner" }]);
    expect(mocks.repository.deleteAccountData).not.toHaveBeenCalled();
  });

  it("report a fault of the server as 500, also when the password check itself breaks", async () => {
    mocks.verifyPassword.mockRejectedValueOnce(new Error("database is away"));
    expect((await DELETE(request("DELETE", { password: "right" }))).status).toBe(500);
    mocks.repository.deleteAccountData.mockRejectedValueOnce(new Error("lock"));
    expect((await DELETE(request("DELETE", { password: "right" }))).status).toBe(500);
    mocks.signOut.mockRejectedValueOnce(new Error("no session"));
    expect((await DELETE(request("DELETE", { password: "right" }))).status).toBe(200);
    expect(mocks.reportInternalError).toHaveBeenCalledTimes(3);
  });

  it("tell whether the current consent is recorded, and record it", async () => {
    expect(await (await GET(request("GET"))).json()).toEqual({ consent: { currentVersion: REGISTRATION_CONSENT_VERSION, acceptedAt: null } });
    expect((await acceptConsent(request("POST", { ...consentBody, consentVersion: "registration-consent-v1" }))).status).toBe(400);
    expect(mocks.repository.saveConsent).not.toHaveBeenCalled();

    mocks.repository.findAccount.mockResolvedValue({ consents: [{ version: REGISTRATION_CONSENT_VERSION, acceptedAt: new Date("2026-02-03T00:00:00Z") }] });
    expect(await (await acceptConsent(request("POST", consentBody))).json()).toEqual({ consent: { currentVersion: REGISTRATION_CONSENT_VERSION, acceptedAt: "2026-02-03T00:00:00.000Z" } });
    expect(mocks.repository.saveConsent).toHaveBeenCalledExactlyOnceWith("u7", REGISTRATION_CONSENT_VERSION);
  });

  it("give one valid JSON file, read page by page and only for this profile", async () => {
    const pages: Record<string, Array<Array<{ id: number }>>> = { DailyHealthData: [[{ id: 1 }, { id: 2 }], [{ id: 3 }]] };
    mocks.repository.readExportPage.mockImplementation(async ({ table }: { table: string }) => pages[table]?.shift() ?? []);
    const response = await download(request("GET"));
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="bodycast-\d{4}-\d\d-\d\d\.json"$/);
    const file = await response.json() as { account: { email: string }; data: Record<string, unknown[]> };
    expect(file.account.email).toBe(user.email);
    expect(file.data.days).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(file.data.heartRate).toEqual([]);
    expect(mocks.repository.readExportPage.mock.calls.every(([, profileId]) => profileId === 7)).toBe(true);
    expect(mocks.repository.readExportPage.mock.calls.filter(([{ table }]) => table === "DailyHealthData").map(([, , after]) => after)).toEqual([null, 2, 3]);
  });

  it("allow one download at a time and free the place after a broken or left one", async () => {
    const open = await download(request("GET"));
    expect((await download(request("GET"))).status).toBe(429);
    await open.body!.cancel();
    mocks.repository.readExportPage.mockRejectedValueOnce(new Error("database is away"));
    await expect((await download(request("GET"))).text()).rejects.toThrow();
    expect(mocks.reportInternalError).toHaveBeenCalledOnce();
    expect((await download(request("GET"))).status).toBe(200);
  });
});
