import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  distDir: process.env.BODYCAST_FULLSITE_PREVIEW === "1" ? ".next-fullsite-preview" : ".next",
  // Dev only: extra hosts (for example a phone on the LAN) allowed to load dev resources such as HMR.
  allowedDevOrigins: process.env.BODYCAST_DEV_ORIGINS?.split(",").map((host) => host.trim()).filter(Boolean) ?? [],
  // The trace follows process.cwd() into the whole checkout. The running server needs none of these.
  outputFileTracingExcludes: {
    "/*": [
      "tests/**/*",
      "docs/**/*",
      "research/**/*",
      "scripts/**/*",
      "prisma/**/*",
      "public/**/*",
      "src/**/*.{ts,tsx,css}",
      "*.md",
      "*.config.{ts,mjs}",
      "Dockerfile*",
      "docker-compose*.yml",
      "tsconfig.json",
      "package-lock.json",
      "node_modules/@prisma/client/runtime/*.{cockroachdb,mysql,sqlite,sqlserver}.*",
    ],
  },
  async headers() {
    return [{
      // Nobody may show the site inside another page, and only the barcode scanner needs a device: the camera.
      // Caddy adds HSTS, nosniff and the referrer policy.
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" },
      ],
    }, {
      source: "/body-map/bodyparts3d-v3/:asset(.*\\.glb)",
      has: [{ type: "query", key: "v", value: "[a-f0-9]{64}" }],
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    }];
  },
};

export default nextConfig;
