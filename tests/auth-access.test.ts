import { beforeEach, describe, expect, it, vi } from "vitest";

const { getEnvMock, findUserMock, getSessionMock, resolveApiKeyMock, consumeLimitMock } = vi.hoisted(() => ({
  getEnvMock: vi.fn(),
  findUserMock: vi.fn(),
  getSessionMock: vi.fn(),
  resolveApiKeyMock: vi.fn(),
  consumeLimitMock: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ getEnv: getEnvMock }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { user: { findUnique: findUserMock } } }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: getSessionMock }, options: {} },
  trustedOrigins: ["http://localhost"],
}));
vi.mock("@/modules/auth/api-keys", () => ({ resolveProfileApiKey: resolveApiKeyMock }));
vi.mock("@/modules/auth/rate-limit", () => ({ consumeApplicationAuthLimit: consumeLimitMock }));

import { getProfilePrincipal } from "@/modules/auth/access";

const shortcutKey = "legacy-ios-shortcut-secret-for-tests";
const ownerEmail = "owner@example.invalid";
const env = {
  IOS_SHORTCUT_API_KEY: shortcutKey,
  LEGACY_IOS_SHORTCUT_ENABLED: "true",
  AUTH_PROFILE_ONE_OWNER_EMAIL: ownerEmail,
};

function request(key?: string): Request {
  const headers = new Headers();
  if (key !== undefined) headers.set("x-api-key", key);
  return new Request("http://localhost/api/v1/health/sync", { headers });
}

describe("Auth access principal resolution", () => {
  beforeEach(() => {
    getEnvMock.mockReset().mockReturnValue(env);
    findUserMock.mockReset().mockResolvedValue(null);
    getSessionMock.mockReset().mockResolvedValue(null);
    resolveApiKeyMock.mockReset().mockResolvedValue(null);
    consumeLimitMock.mockReset().mockResolvedValue({ allowed: true });
  });

  it("maps the enabled shared iOS key to the configured verified owner Profile", async () => {
    findUserMock.mockResolvedValue({ emailVerified: true, profile: { id: 23 } });

    await expect(getProfilePrincipal(request(shortcutKey))).resolves.toEqual({
      profileId: 23,
      userId: null,
      method: "legacy-shortcut",
    });
    expect(findUserMock).toHaveBeenCalledWith({
      where: { email: ownerEmail },
      select: { emailVerified: true, profile: { select: { id: true } } },
    });
  });

  it("preserves the shared key for the configured owner when their Profile is Profile 1", async () => {
    findUserMock.mockResolvedValue({ emailVerified: true, profile: { id: 1 } });

    await expect(getProfilePrincipal(request(shortcutKey))).resolves.toEqual({
      profileId: 1,
      userId: null,
      method: "legacy-shortcut",
    });
    expect(findUserMock).toHaveBeenCalledWith({
      where: { email: ownerEmail },
      select: { emailVerified: true, profile: { select: { id: true } } },
    });
  });

  it("normalizes configured owner email before resolving the shared key", async () => {
    getEnvMock.mockReturnValue({ ...env, AUTH_PROFILE_ONE_OWNER_EMAIL: " Owner@Example.Invalid " });
    findUserMock.mockResolvedValue({ emailVerified: true, profile: { id: 23 } });

    await expect(getProfilePrincipal(request(shortcutKey))).resolves.toMatchObject({ profileId: 23 });
    expect(findUserMock).toHaveBeenCalledWith(expect.objectContaining({ where: { email: ownerEmail } }));
  });

  it("fails closed when the shared key has no configured owner email", async () => {
    getEnvMock.mockReturnValue({ ...env, AUTH_PROFILE_ONE_OWNER_EMAIL: undefined });

    await expect(getProfilePrincipal(request(shortcutKey))).resolves.toBeNull();
    expect(findUserMock).not.toHaveBeenCalled();
  });

  it.each([
    { description: "legacy support is disabled", environment: { ...env, LEGACY_IOS_SHORTCUT_ENABLED: "false" }, key: shortcutKey },
    { description: "the supplied shared key is invalid", environment: env, key: "wrong-key" },
  ])("does not resolve the owner when $description", async ({ environment, key }) => {
    getEnvMock.mockReturnValue(environment);

    await expect(getProfilePrincipal(request(key))).resolves.toBeNull();
    expect(findUserMock).not.toHaveBeenCalled();
  });

  it.each([
    { description: "the owner is unverified", owner: { emailVerified: false, profile: { id: 1 } } },
    { description: "the owner has no Profile relation", owner: { emailVerified: true, profile: null } },
    { description: "the configured owner does not exist", owner: null },
  ])("fails closed when $description", async ({ owner }) => {
    findUserMock.mockResolvedValue(owner);

    await expect(getProfilePrincipal(request(shortcutKey))).resolves.toBeNull();
    expect(findUserMock).toHaveBeenCalledWith(expect.objectContaining({ where: { email: ownerEmail } }));
  });

  it("keeps personal API-key principals ahead of the shared legacy key lookup", async () => {
    const personal = { profileId: 42, userId: null, method: "api-key" as const, apiKeyId: "key-42" };
    resolveApiKeyMock.mockResolvedValue(personal);

    await expect(getProfilePrincipal(request("bc_live_personal-key"))).resolves.toEqual(personal);
    expect(getEnvMock).not.toHaveBeenCalled();
    expect(findUserMock).not.toHaveBeenCalled();
  });

  it("keeps session principals bound to their verified user's persisted Profile", async () => {
    getSessionMock.mockResolvedValue({ user: { id: "user-41", emailVerified: true } });
    findUserMock.mockResolvedValue({
      id: "user-41",
      email: "tenant@example.invalid",
      emailVerified: true,
      passwordChangeRequired: false,
      profile: { id: 41 },
    });

    await expect(getProfilePrincipal(request())).resolves.toEqual({
      profileId: 41,
      userId: "user-41",
      method: "session",
    });
    expect(findUserMock).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "user-41" } }));
  });
});
