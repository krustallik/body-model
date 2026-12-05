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
 * This is an optimistic UI redirect only. Every data API independently
 * authenticates and resolves its Profile; the presence of a cookie is never
 * treated as authorization.
 */
export function proxy(request: NextRequest) {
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

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/history/:path*",
    "/training/:path*",
    "/body-map/:path*",
    "/qa/body-map-iphone/:path*",
    "/forecast/:path*",
    "/goal/:path*",
    "/diagnostics/:path*",
    "/settings/:path*",
    "/onboarding",
    "/password-setup",
  ],
};
