import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

function isVersionedPublicBodyMapModel(request: NextRequest): boolean {
  if (request.method !== "GET") return false;
  if (!/^\/body-map\/bodyparts3d-v3\/[A-Za-z0-9][A-Za-z0-9._-]*\.glb$/.test(request.nextUrl.pathname)) return false;
  if (/^\?v=[0-9a-f]{64}$/.test(request.nextUrl.search)) return true;
  if (process.env.BODYCAST_B2_IPHONE_QA_ENABLED !== "1") return false;
  const entries = [...request.nextUrl.searchParams.entries()];
  return entries.length === 2
    && request.nextUrl.searchParams.getAll("v").length === 1
    && request.nextUrl.searchParams.getAll("qaRun").length === 1
    && /^[0-9a-f]{64}$/.test(request.nextUrl.searchParams.get("v") ?? "")
    && /^[0-9a-f]{32}$/.test(request.nextUrl.searchParams.get("qaRun") ?? "");
}

function isBodyMapV3Glb(request: NextRequest): boolean {
  return /^\/body-map\/bodyparts3d-v3\/.+\.glb$/i.test(request.nextUrl.pathname);
}

function isPublicBodyMapManifest(request: NextRequest): boolean {
  return request.method === "GET"
    && request.nextUrl.pathname === "/body-map/bodyparts3d-v3/manifest.json"
    && request.nextUrl.search === "";
}

/**
 * The only pages a visitor may open without a session: sign in, register and
 * recover a password. Every other page is redirected to /login, so a new page is
 * protected by default and has to be added here on purpose to become public.
 */
const PUBLIC_AUTH_PAGES: ReadonlySet<string> = new Set(["/login", "/register", "/forgot-password"]);

/**
 * This is an optimistic UI redirect only. Every data API independently
 * authenticates and resolves its Profile; the presence of a cookie is never
 * treated as authorization.
 */
export function proxy(request: NextRequest) {
  if (PUBLIC_AUTH_PAGES.has(request.nextUrl.pathname)) return NextResponse.next();
  // Exercise/category illustrations are public static files. The image optimizer
  // fetches them without the browser session cookie, so they must bypass the
  // optimistic page redirect. Training APIs still authenticate independently.
  if (/^\/training\/(?:categories|exercises)\/[^/]+\.(?:webp|png|jpe?g)$/i.test(request.nextUrl.pathname)) {
    return NextResponse.next();
  }
  if (request.nextUrl.pathname === "/qa/body-map-iphone"
    && process.env.BODYCAST_B2_IPHONE_QA_ENABLED === "1") {
    return NextResponse.next();
  }
  if (isPublicBodyMapManifest(request)) return NextResponse.next();
  if (isVersionedPublicBodyMapModel(request)) return NextResponse.next();
  if (getSessionCookie(request)) return NextResponse.next();
  const response = NextResponse.redirect(new URL("/login", request.url));
  if (isBodyMapV3Glb(request)) {
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
  }
  return response;
}

// Deny by default: every path runs through the proxy except the ones that cannot
// carry a page. /api routes authenticate themselves (session, API key or agent
// key) and Next's own assets and the site icon are served before any session
// exists. /mcp is the calorie diary's MCP connector: its agent key is part of the path
// and it authenticates itself, like /api. /.well-known/ is left to 404, so a connector client that probes it for
// OAuth discovery gets a plain 404 and not the login page. A new top-level page is therefore protected
// without being listed here.
export const config = {
  matcher: ["/((?!api/|mcp/|\\.well-known/|_next/|favicon\\.ico|icon\\.svg).*)"],
};
