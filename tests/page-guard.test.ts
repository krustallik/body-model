import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  redirect: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers({ cookie: "session=value" }) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/modules/auth/access", () => ({ getAuthenticatedUser: mocks.getAuthenticatedUser }));

import { requireSignedInPage } from "@/modules/auth/page-guard";

const user = { userId: "u1", email: "person@example.test", profileId: 1, passwordChangeRequired: false };

describe("requireSignedInPage", () => {
  beforeEach(() => {
    mocks.getAuthenticatedUser.mockReset();
    mocks.redirect.mockClear();
    vi.stubEnv("BODYCAST_DEMO_MODE", "0");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("returns the validated user", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(user);
    await expect(requireSignedInPage()).resolves.toEqual(user);
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("sends a visitor without a valid session to /login", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null);
    await expect(requireSignedInPage()).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("sends a user who still has to choose a password to /password-setup", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ ...user, passwordChangeRequired: true });
    await expect(requireSignedInPage()).rejects.toThrow("NEXT_REDIRECT:/password-setup");
  });

  it("is skipped only by the explicit local demo mode outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BODYCAST_DEMO_MODE", "1");
    mocks.getAuthenticatedUser.mockResolvedValue(null);
    await expect(requireSignedInPage()).resolves.toBeNull();
    expect(mocks.getAuthenticatedUser).not.toHaveBeenCalled();
  });

  it("cannot be skipped in production, even with the demo flag set", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BODYCAST_DEMO_MODE", "1");
    mocks.getAuthenticatedUser.mockResolvedValue(null);
    await expect(requireSignedInPage()).rejects.toThrow("NEXT_REDIRECT:/login");
  });
});
