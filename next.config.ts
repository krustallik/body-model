import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  distDir: process.env.BODYCAST_FULLSITE_PREVIEW === "1" ? ".next-fullsite-preview" : ".next",
  // Dev only: extra hosts (for example a phone on the LAN) allowed to load dev resources such as HMR.
  allowedDevOrigins: process.env.BODYCAST_DEV_ORIGINS?.split(",").map((host) => host.trim()).filter(Boolean) ?? [],
  async headers() {
    return [{
      source: "/body-map/bodyparts3d-v3/:asset(.*\\.glb)",
      has: [{ type: "query", key: "v", value: "[a-f0-9]{64}" }],
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    }];
  },
};

export default nextConfig;
