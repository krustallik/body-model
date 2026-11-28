import http from "node:http";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

function matchesHost(route, host) {
  return Array.isArray(route?.match)
    && route.match.some((matcher) => Array.isArray(matcher?.host) && matcher.host.includes(host));
}

function collectRoutes(routes, host, upstreams, inheritedHostMatch = false) {
  if (!Array.isArray(routes)) return;
  for (const route of routes) {
    const hostMatch = inheritedHostMatch || matchesHost(route, host);
    if (!hostMatch) continue;
    collectHandlers(route.handle, host, upstreams, hostMatch);
    collectRoutes(route.routes, host, upstreams, hostMatch);
  }
}

function collectHandlers(handlers, host, upstreams, hostMatch) {
  if (!Array.isArray(handlers)) return;
  for (const handler of handlers) {
    if (handler?.handler === "reverse_proxy" && hostMatch) {
      for (const upstream of handler.upstreams ?? []) {
        if (typeof upstream?.dial === "string") upstreams.push(upstream.dial);
      }
    }
    collectRoutes(handler?.routes, host, upstreams, hostMatch);
    collectHandlers(handler?.handle, host, upstreams, hostMatch);
  }
}

export function selectBodyCastUpstream(servers, appHost) {
  if (!appHost || !servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error("Loaded Caddy HTTP server configuration is missing or malformed.");
  }
  const upstreams = [];
  for (const server of Object.values(servers)) collectRoutes(server?.routes, appHost, upstreams);
  const unique = [...new Set(upstreams)];
  if (unique.length !== 1) throw new Error("Loaded Caddy config does not identify exactly one BodyCast upstream.");
  const match = /^(bodycast-app-prod|bodycast-app-candidate):3000$/.exec(unique[0]);
  if (!match) throw new Error("Loaded Caddy config points BodyCast at an unapproved upstream.");
  return match[1];
}

export function readLoadedBodyCastUpstream(socketPath, appHost) {
  if (!isAbsolute(socketPath)) return Promise.reject(new Error("Caddy admin socket path must be absolute."));
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path: "/config/apps/http/servers/", method: "GET", timeout: 5_000 }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) request.destroy(new Error("Loaded Caddy configuration exceeded the read limit."));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error("Caddy admin API did not return the active HTTP servers."));
        try {
          resolve(selectBodyCastUpstream(JSON.parse(Buffer.concat(chunks).toString("utf8")), appHost));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("Caddy admin API request timed out.")));
    request.on("error", reject);
    request.end();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , socketPath, appHost] = process.argv;
  readLoadedBodyCastUpstream(socketPath ?? "", appHost ?? "")
    .then((upstream) => process.stdout.write(`${upstream}\n`))
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
