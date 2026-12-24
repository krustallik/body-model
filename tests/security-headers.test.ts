import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("security headers", () => {
  it("forbids framing and unused devices on every path, and does not name the framework", async () => {
    const all = (await nextConfig.headers!()).find(({ source }) => source === "/:path*");
    const headers = Object.fromEntries(all!.headers.map(({ key, value }) => [key, value]));
    expect(headers["Content-Security-Policy"]).toBe("frame-ancestors 'none'");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Permissions-Policy"]).toContain("camera=(self)");
    expect(headers["Permissions-Policy"]).toContain("geolocation=()");
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
