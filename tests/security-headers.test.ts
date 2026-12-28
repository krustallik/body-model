import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("security headers", () => {
  it("forbids framing and unused devices on every path, and does not name the framework", async () => {
    const all = (await nextConfig.headers!()).find(({ source }) => source === "/:path*");
    const headers = Object.fromEntries(all!.headers.map(({ key, value }) => [key, value]));
    const policy = Object.fromEntries(headers["Content-Security-Policy"].split("; ").map((rule) => [rule.split(" ")[0], rule]));
    expect(policy["frame-ancestors"]).toBe("frame-ancestors 'none'");
    expect(policy["default-src"]).toBe("default-src 'self'");
    expect(policy["script-src"]).toBe("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");
    expect(policy["connect-src"]).toBe("connect-src 'self' data: blob:");
    expect(headers["Content-Security-Policy"]).not.toMatch(/https?:|\*/);
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Permissions-Policy"]).toContain("camera=(self)");
    expect(headers["Permissions-Policy"]).toContain("geolocation=()");
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
