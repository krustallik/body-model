import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { getSessionCookie } = vi.hoisted(() => ({ getSessionCookie: vi.fn() }));

vi.mock("better-auth/cookies", () => ({ getSessionCookie }));

import { config, proxy } from "@/proxy";

describe("page proxy", () => {
  beforeEach(() => {
    getSessionCookie.mockReturnValue(null);
    vi.stubEnv("BODYCAST_B2_IPHONE_QA_ENABLED", "0");
  });

  afterEach(() => vi.unstubAllEnvs());

  function request(path: string, method = "GET") {
    return new NextRequest(`https://bodycast.example${path}`, { method });
  }

  function expectNext(path: string) {
    const response = proxy(request(path));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  }

  function expectLoginRedirect(path: string, method = "GET") {
    const response = proxy(request(path, method));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://bodycast.example/login");
  }

  function expectNonCacheableLoginRedirect(path: string, method = "GET") {
    const response = proxy(request(path, method));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://bodycast.example/login");
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
  }

  it.each([
    "/training/categories/arms.webp",
    "/training/exercises/lying-ez-bar-triceps-extension-flat.webp",
    "/training/exercises/goblet-squat.png",
  ])("allows public training illustration %s through without a session", (pathname) => {
    expectNext(pathname);
  });

  it.each(["/login", "/register", "/forgot-password"])("lets the sign-in and registration page %s through without a session", (pathname) => {
    expectNext(pathname);
  });

  it.each([
    "/",
    "/dashboard",
    "/calorie-diary",
    "/dev/body-map",
    "/login/extra",
    "/register/step",
    "/forgot-password/x",
    "/settings/profile",
    "/onboarding",
    "/password-setup",
    "/a-page-that-does-not-exist-yet",
  ])("redirects %s to /login without a session", (pathname) => {
    expectLoginRedirect(pathname);
  });

  it.each(["/", "/calorie-diary", "/dev/body-map", "/dashboard"])("lets %s through when a session cookie is present", (pathname) => {
    getSessionCookie.mockReturnValue("cookie");
    expectNext(pathname);
  });

  it("does not run for API routes or Next assets, which authenticate on their own", () => {
    const matcher = String(config.matcher[0]);
    expect(matcher).toContain("api/");
    expect(matcher).toContain("_next/");
  });

  it("still redirects protected Training pages without a session", () => {
    expectLoginRedirect("/training/programs/new");
  });

  it("allows only the exact B2 QA page without a session when explicitly enabled", () => {
    vi.stubEnv("BODYCAST_B2_IPHONE_QA_ENABLED", "1");
    expectNext("/qa/body-map-iphone");
    expectLoginRedirect("/qa/body-map-iphone/nested");
    expectLoginRedirect("/qa/body-map-iphone/other/file");
  });

  it.each(["0", "true", "yes", ""])("keeps the B2 QA page protected when the flag is %j", (flag) => {
    vi.stubEnv("BODYCAST_B2_IPHONE_QA_ENABLED", flag);
    expectLoginRedirect("/qa/body-map-iphone");
  });

  it("allows only a single-file v3 GLB with exactly one lowercase SHA-256 v query", () => {
    const version = "a".repeat(64);
    expectNext(`/body-map/bodyparts3d-v3/bodyparts3d-v4.0-full-body-v3.glb?v=${version}`);
  });

  it.each([
    ["unversioned", "/body-map/bodyparts3d-v3/model.glb", "GET"],
    ["malformed version", `/body-map/bodyparts3d-v3/model.glb?v=${"a".repeat(63)}`, "GET"],
    ["HEAD", `/body-map/bodyparts3d-v3/model.glb?v=${"a".repeat(64)}`, "HEAD"],
  ])("does not cache a %s v3 GLB auth redirect", (_description, path, method) => {
    expectNonCacheableLoginRedirect(path, method);
  });

  it("allows a fresh QA cache key only while the exact QA feature flag is enabled", () => {
    const version = "a".repeat(64);
    const key = "b".repeat(32);
    vi.stubEnv("BODYCAST_B2_IPHONE_QA_ENABLED", "1");
    expectNext(`/body-map/bodyparts3d-v3/bodyparts3d-v4.0-full-body-v3.glb?v=${version}&qaRun=${key}`);
    expectLoginRedirect(`/body-map/bodyparts3d-v3/bodyparts3d-v4.0-full-body-v3.glb?v=${version}&qaRun=${key}&other=1`);
    expectLoginRedirect(`/body-map/bodyparts3d-v3/bodyparts3d-v4.0-full-body-v3.glb?v=${version}&qaRun=short`);
  });

  it("allows the exact public v3 manifest GET without a session", () => {
    expectNext("/body-map/bodyparts3d-v3/manifest.json");
  });

  it.each([
    "/body-map",
    "/body-map/other",
    "/body-map/bodyparts3d-v3/model.glb",
    "/body-map/bodyparts3d-v3/manifest.json/",
    "/body-map/bodyparts3d-v2/manifest.json",
    "/body-map/bodyparts3d-v3/nested/manifest.json",
    "/body-map/bodyparts3d-v3/manifest.json?cache=1",
    `/body-map/bodyparts3d-v3/model.glb?v=${"a".repeat(63)}`,
    `/body-map/bodyparts3d-v3/model.glb?v=${"A".repeat(64)}`,
    `/body-map/bodyparts3d-v3/model.glb?V=${"a".repeat(64)}`,
    `/body-map/bodyparts3d-v3/model.glb?v=${"a".repeat(64)}&v=${"a".repeat(64)}`,
    `/body-map/bodyparts3d-v3/model.glb?v=${"a".repeat(64)}&other=1`,
    `/body-map/bodyparts3d-v3/model.glb?v=${"a".repeat(64)}&qaRun=${"b".repeat(32)}`,
    `/body-map/bodyparts3d-v3/nested/model.glb?v=${"a".repeat(64)}`,
    `/body-map/bodyparts3d-v2/model.glb?v=${"a".repeat(64)}`,
    `/body-map/bodyparts3d-v3/model.obj?v=${"a".repeat(64)}`,
  ])("retains auth redirect for non-public Body Map paths or malformed assets: %s", (path) => {
    expectLoginRedirect(path);
  });

  it("keeps non-GET requests to the public manifest protected", () => {
    expectLoginRedirect("/body-map/bodyparts3d-v3/manifest.json", "POST");
  });
});
