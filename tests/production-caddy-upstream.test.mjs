import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLoadedBodyCastUpstream, selectBodyCastUpstream } from "../scripts/production-caddy-upstream.mjs";

const APP_HOST = "bodycast.example.test";
const servers = [];

function config(upstream = "bodycast-app-prod:3000") {
  return {
    bodycast: {
      routes: [{
        match: [{ host: [APP_HOST] }],
        handle: [{ handler: "subroute", routes: [{ handle: [{
          handler: "reverse_proxy", upstreams: [{ dial: upstream }],
        }] }] }],
      }],
    },
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

describe("loaded BodyCast Caddy upstream", () => {
  it("selects one approved upstream for the exact host from nested handlers", () => {
    expect(selectBodyCastUpstream(config("bodycast-app-candidate:3000"), APP_HOST)).toBe("bodycast-app-candidate");
  });

  it("fails closed for missing, ambiguous, or unapproved host routes", () => {
    expect(() => selectBodyCastUpstream({}, APP_HOST)).toThrow(/exactly one BodyCast upstream/);
    expect(() => selectBodyCastUpstream({ ...config(), another: config("bodycast-app-candidate:3000").bodycast }, APP_HOST))
      .toThrow(/exactly one BodyCast upstream/);
    expect(() => selectBodyCastUpstream(config("other-service:3000"), APP_HOST)).toThrow(/unapproved upstream/);
  });

  it.skipIf(process.platform === "win32")("reads the active server config through the read-only admin API", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "bodycast-caddy-admin-"));
    const socketPath = path.join(root, "admin.sock");
    const server = createServer((request, response) => {
      expect(request.method).toBe("GET");
      expect(request.url).toBe("/config/apps/http/servers/");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(config("bodycast-app-candidate:3000")));
    });
    servers.push(server);
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
      });
      await expect(readLoadedBodyCastUpstream(socketPath, APP_HOST)).resolves.toBe("bodycast-app-candidate");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
