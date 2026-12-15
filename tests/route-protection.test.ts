import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { getSessionCookie } = vi.hoisted(() => ({ getSessionCookie: vi.fn() }));
vi.mock("better-auth/cookies", () => ({ getSessionCookie }));

import { config, proxy } from "@/proxy";

/**
 * Deny-by-default inventory. Every page and every API route in src/app must either
 * require a signed-in user or be listed below with the reason it is public. A new
 * route that does neither fails here, so a route cannot ship unprotected by accident.
 */

const APP_ROOT = path.join(process.cwd(), "src", "app");

/** Pages a visitor may open without a session. Keep this list short and justified. */
const PUBLIC_PAGES: Record<string, string> = {
  "/login": "sign-in",
  "/register": "registration",
  "/forgot-password": "password recovery",
  "/": "redirect only; the proxy sends a visitor without a session to /login first",
  "/qa/body-map-iphone": "404 unless BODYCAST_B2_IPHONE_QA_ENABLED=1; read-only QA harness",
};

/** API routes that answer without a session, with the reason. Everything else must authenticate. */
const PUBLIC_API_ROUTES: Record<string, string> = {
  "/api/auth/[...all]": "better-auth sign-in, sign-up and session endpoints, rate limited",
  "/api/account/login": "sign-in; throttled per IP and per email",
  "/api/registration/start": "registration; throttled and email-quota limited",
  "/api/registration/resend": "registration code resend; throttled and email-quota limited",
  "/api/registration/password-reset/request": "password recovery request; throttled and email-quota limited",
  "/api/health": "liveness probe for the load balancer and deploy gate; returns only { status }",
  "/api/readiness": "readiness probe for the deploy gate; returns only { status, database }",
  "/api/dev/body-map-prototype/asset": "404 outside NODE_ENV=development; serves only the public 3D model files",
  "/api/dev/body-map-prototype/manifest": "404 outside NODE_ENV=development; serves only the public 3D model manifest",
};

/** Identifiers that resolve a profile from a session, an API key or an agent key. */
const AUTH_IDENTIFIER = /\b(?:getSessionPrincipal|getProfilePrincipal|getAuthenticatedUser|getPageUser|modelPrincipal|resolveCalorieAgentKey)\b/;
/** What a page or layout calls to validate the session on the server. */
const PAGE_GUARD_IDENTIFIER = /\b(?:requireSignedInPage|getAuthenticatedUser|getPageUser)\s*\(/;

function walk(directory: string, fileName: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, fileName, found);
    else if (entry.name === fileName) found.push(full);
  }
  return found;
}

function routeOf(file: string): string {
  const relative = path.relative(APP_ROOT, path.dirname(file)).split(path.sep).filter(Boolean);
  const visible = relative.filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${visible.join("/")}`;
}

function read(file: string): string {
  return readFileSync(file, "utf8");
}

/** The page file and every layout from its folder up to, but not including, the root layout. */
function guardingFiles(pageFile: string): string[] {
  const files = [pageFile];
  let directory = path.dirname(pageFile);
  while (directory !== APP_ROOT && directory.startsWith(APP_ROOT)) {
    files.push(path.join(directory, "layout.tsx"));
    directory = path.dirname(directory);
  }
  return files.filter((file) => {
    try {
      readFileSync(file);
      return true;
    } catch {
      return false;
    }
  });
}

const pageFiles = walk(APP_ROOT, "page.tsx");
const apiFiles = walk(path.join(APP_ROOT, "api"), "route.ts");
// The MCP connector lives outside /api: its agent key is in the path, so the proxy must not redirect it to /login.
const mcpFiles = walk(path.join(APP_ROOT, "mcp"), "route.ts");

describe("page protection", () => {
  it("finds the pages", () => {
    expect(pageFiles.length).toBeGreaterThan(15);
  });

  it.each(pageFiles.map((file) => [routeOf(file), file] as const))(
    "%s is public on purpose or validates the session on the server",
    (route, file) => {
      if (route in PUBLIC_PAGES) return;
      const guarded = guardingFiles(file).some((candidate) => PAGE_GUARD_IDENTIFIER.test(read(candidate)));
      expect(guarded, `${route} renders for a visitor without a session: guard its layout with requireSignedInPage()`).toBe(true);
    },
  );

  it("keeps the public page list free of stale entries", () => {
    const routes = new Set(pageFiles.map(routeOf));
    expect(Object.keys(PUBLIC_PAGES).filter((route) => !routes.has(route))).toEqual([]);
  });

  it("sends every non-public page to /login at the proxy when there is no session", () => {
    getSessionCookie.mockReturnValue(null);
    const covered = new RegExp(compiledMatcher());
    for (const file of pageFiles) {
      const route = routeOf(file);
      const url = `https://bodycast.example${route.replace(/\[[^\]]+\]/g, "1")}`;
      const sample = new URL(url).pathname;
      expect(covered.test(sample), `${route} must run through the proxy`).toBe(true);
      const response = proxy(new NextRequest(url));
      if (route in PUBLIC_PAGES && route !== "/") continue;
      if (route === "/qa/body-map-iphone") continue;
      expect(response.headers.get("location"), `${route} must redirect to /login without a session`).toBe("https://bodycast.example/login");
    }
  });
});

describe("API protection", () => {
  it("finds the routes", () => {
    expect(apiFiles.length).toBeGreaterThan(60);
  });

  it.each(apiFiles.map((file) => [routeOf(file), file] as const))(
    "%s is public on purpose or authenticates the caller",
    (route, file) => {
      if (route in PUBLIC_API_ROUTES) return;
      expect(AUTH_IDENTIFIER.test(read(file)), `${route} does not authenticate: resolve a principal before touching data`).toBe(true);
    },
  );

  it("keeps the public API list free of stale entries", () => {
    const routes = new Set(apiFiles.map(routeOf));
    expect(Object.keys(PUBLIC_API_ROUTES).filter((route) => !routes.has(route))).toEqual([]);
  });
});

describe("MCP connector protection", () => {
  it("finds the connector route", () => {
    expect(mcpFiles.map(routeOf)).toEqual(["/mcp/[agentKey]"]);
  });

  it.each(mcpFiles.map((file) => [routeOf(file), file] as const))(
    "%s authenticates the agent key before it touches data",
    (_route, file) => {
      // The route hands the path key to the handler, which resolves it with the same resolver as the Agent API.
      expect(read(file)).toMatch(/handleMcpRequest\(/);
      const handler = read(path.join(process.cwd(), "src", "modules", "calorie-diary", "mcp-calorie.http.ts"));
      expect(AUTH_IDENTIFIER.test(handler)).toBe(true);
      expect(handler.indexOf("authorizeAgentToken(")).toBeLessThan(handler.indexOf("readBoundedJson("));
    },
  );
});

describe("proxy matcher", () => {
  const covered = () => new RegExp(compiledMatcher());

  it.each(["/", "/dashboard", "/calorie-diary", "/dev/body-map", "/some/new/page", "/login", "/training/exercises/a.webp"])(
    "runs the proxy for %s",
    (pathname) => expect(covered().test(pathname)).toBe(true),
  );

  it.each(["/api/health", "/api/v1/sleep", "/mcp/bc_agent_abcdefghijklmnopqrst.secret", "/.well-known/oauth-protected-resource", "/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/icon.svg"])(
    "leaves %s to its own handling",
    (pathname) => expect(covered().test(pathname)).toBe(false),
  );
});

function compiledMatcher(): string {
  const require = createRequire(import.meta.url);
  const { getMiddlewareMatchers } = require("next/dist/build/analysis/get-page-static-info") as {
    getMiddlewareMatchers: (matcher: unknown, nextConfig: unknown) => Array<{ regexp: string }>;
  };
  return getMiddlewareMatchers(config.matcher, { i18n: undefined, basePath: "" })[0].regexp;
}
