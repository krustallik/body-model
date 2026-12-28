import type { NextConfig } from "next";

// Scripts, styles, pictures and requests come only from this site. Next writes its own inline scripts, hence
// 'unsafe-inline'; WebAssembly unpacks the 3D body model. The development server also needs eval and a web socket.
const development = process.env.NODE_ENV === "development";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${development ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' data: blob:${development ? " ws: wss:" : ""}`,
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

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
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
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
