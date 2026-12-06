import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bashAvailable, bashExecutable, createFixture, runFixture } from "./helpers/production-release-cutover-fixture";

describe("direct SSH-script production release path safety", () => {
  it("keeps full Caddy validation at preflight and uses route identity probes without the duplicate eight-second parse", () => {
    const primitives = readFileSync(path.resolve("scripts/production-route-primitives.sh"), "utf8");
    const writerDrain = readFileSync(path.resolve("scripts/production-writer-drain.sh"), "utf8");
    const cutover = readFileSync(path.resolve("scripts/production-traffic-cutover.sh"), "utf8");
    const maintenanceCheck = primitives.slice(
      primitives.indexOf("bodycast_verify_exact_maintenance_route() {"),
      primitives.indexOf("\n}\n", primitives.indexOf("bodycast_verify_exact_maintenance_route() {")),
    );
    const servingCheck = primitives.slice(
      primitives.indexOf("bodycast_verify_exact_serving_route() {"),
      primitives.indexOf("\n}\n", primitives.indexOf("bodycast_verify_exact_serving_route() {")),
    );

    expect(maintenanceCheck).not.toContain("caddy validate");
    expect(servingCheck).not.toContain("caddy validate");
    expect(servingCheck).toContain("bodycast_loaded_serving_upstream");
    expect(writerDrain).toContain('docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile');
    expect(writerDrain).toContain("bodycast_probe_public_maintenance \"$maintenance_marker\"");
    expect(primitives).toContain("caddy validate --adapter caddyfile --config -");
    expect(primitives).toContain("timeout 8s docker exec gymbeam-caddy caddy reload");
    const v3Postflight = cutover.slice(cutover.indexOf('if [[ "$MODE" == "v3-postflight" ]]'), cutover.indexOf('if [[ "$MODE" == "full-history-recalculate" ]]'));
    expect(v3Postflight.indexOf("bodycast_verify_exact_maintenance_route")).toBeGreaterThanOrEqual(0);
    expect(v3Postflight.indexOf("bodycast_probe_public_maintenance")).toBeGreaterThan(v3Postflight.indexOf("bodycast_verify_exact_maintenance_route"));
  });

  it.skipIf(!bashAvailable)("keeps production probe origin fixed and permits only isolated localhost rehearsal ports", () => {
    const primitives = path.resolve("scripts/production-route-primitives.sh");
    const origin = (host: string, isolated: string, port: string) => spawnSync(bashExecutable!, ["-c",
      `source "$1"; APP_HOST="$2" BODYCAST_ISOLATED_REHEARSAL="$3" BODYCAST_REHEARSAL_HTTPS_PORT="$4" bodycast_public_https_origin`,
      "bodycast-route-origin", primitives, host, isolated, port], { encoding: "utf8" });

    expect(origin("bodycast.example", "0", "").stdout.trim()).toBe("https://bodycast.example");
    expect(origin("localhost", "1", "8443").stdout.trim()).toBe("https://localhost:8443");
    for (const [host, isolated, port] of [
      ["bodycast.example", "1", "8443"],
      ["localhost", "1", "443"],
      ["localhost", "1", ""],
      ["bodycast.example", "0", "8443"],
    ]) {
      expect(origin(host, isolated, port).status).not.toBe(0);
    }
  });

  it.skipIf(!bashAvailable)("rejects unsafe route roots before Docker or Git freshness operations", () => {
    for (const invalidPath of ["/", "/./", "//", "/../"]) {
      const fixture = createFixture();
      const result = runFixture(fixture, "bash scripts/deploy.sh", {
        DEPLOY_SHA: fixture.candidateSha,
        CADDY_ROUTES_PATH: invalidPath,
      });

      expect(result.status, `path ${invalidPath}`).not.toBe(0);
      expect(result.stderr).toContain("CADDY_ROUTES_PATH may not resolve to the filesystem root.");
      expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
      expect(existsSync(path.join(fixture.root, "events.log"))).toBe(false);
    }
  }, 30_000);

  it.skipIf(!bashAvailable)("runs the fixed exact-SHA deploy script without a host authority installation", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-sha"), "utf8").trim()).toBe(fixture.candidateSha);
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).toContain("load --input");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("build app");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("up -d db");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects unsafe route roots at the direct traffic entrypoint before Docker", () => {
    for (const invalidPath of ["/", "/./", "//", "/../"]) {
      const fixture = createFixture();
      const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
        CADDY_ROUTES_PATH: invalidPath,
      });

      expect(result.status, `path ${invalidPath}`).not.toBe(0);
      expect(result.stderr).toContain("CADDY_ROUTES_PATH may not resolve to the filesystem root.");
      expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
      expect(existsSync(path.join(fixture.root, "events.log"))).toBe(false);
    }
  }, 30_000);

  it.skipIf(!bashAvailable)("performs maintenance and writer drain directly when no authority service is installed", () => {
    const fixture = createFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      DEPLOY_SHA: fixture.candidateSha,
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(routePath, "utf8")).toContain(
      'respond "BodyCast is temporarily unavailable while the model is updated." 503',
    );
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.root, "app-present"), "utf8").trim()).toBe("false");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("stop app");
    expect(dockerLog).not.toContain("up -d db");
    expect(result.stdout).toContain("PostgreSQL writers are drained");
  }, 30_000);
});
