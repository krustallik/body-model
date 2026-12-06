import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { bashAvailable, bashExecutable, toBashPath } from "./helpers/production-release-cutover-fixture.ts";
import { evaluateProductionWriterTopology } from "../scripts/production-writer-drain.mjs";

const roots = [];
const appId = "a".repeat(64);
const appImage = `sha256:${"b".repeat(64)}`;
const releaseSha = "c".repeat(40);
const dbId = "d".repeat(64);
const appHost = "localhost";

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "bodycast-preserved-app-drain-"));
  roots.push(root);
  const bin = path.join(root, "bin");
  const routes = path.join(root, "routes");
  mkdirSync(bin);
  mkdirSync(routes);
  const dockerPath = path.resolve("scripts/production-writer-drain.sh");
  const fakeDocker = `#!/usr/bin/env node
const args = process.argv.slice(2);
const joined = args.join(" ");
const target = args.at(-1);
const emit = (value) => process.stdout.write(value);
if (args[0] === "info") process.exit(0);
if (args[0] === "ps") { emit(process.env.BODYCAST_FAKE_APP_PRESENT === "0" ? "" : "bodycast-app-prod\\n"); process.exit(0); }
if (args[0] === "compose") {
  emit(JSON.stringify({ services: { migrate: { environment: { DATABASE_URL: "postgresql://bodycast:TEST_PASSWORD@db:5432/bodycast" } } } }));
  process.exit(0);
}
if (args[0] === "inspect") {
  const format = args[2] ?? "";
  const isDb = target === "bodycast-db-prod";
  const values = [
    ["{{.Id}}", isDb ? "${dbId}" : process.env.BODYCAST_FAKE_APP_ID ?? "${appId}"],
    ["{{.Image}}", process.env.BODYCAST_FAKE_APP_IMAGE ?? "${appImage}"],
    ["{{.State.Status}}", isDb ? "running" : process.env.BODYCAST_FAKE_APP_STATUS ?? "running"],
    ["{{.HostConfig.RestartPolicy.Name}}", "unless-stopped"],
    ["org.bodycast.release-sha", process.env.BODYCAST_FAKE_APP_SHA ?? "${releaseSha}"],
    ["{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}", isDb ? process.env.BODYCAST_FAKE_DB_HEALTH ?? "healthy" : "unhealthy"],
    ["{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}", isDb ? process.env.BODYCAST_FAKE_DB_NETWORKS ?? "bodycast-backend-prod\\n" : (process.env.BODYCAST_FAKE_APP_NETWORKS ?? "bodycast-shared-proxy\\n")],
  ];
  const match = values.find(([needle]) => format.includes(needle));
  if (!match) process.exit(2);
  emit(match[1]);
  process.exit(0);
}
if (args[0] === "port") process.exit(0);
if (args[0] === "network" && args[1] === "inspect") {
  emit(process.env.BODYCAST_FAKE_BACKEND_CONTAINERS ?? "bodycast-db-prod\\n");
  process.exit(0);
}
if (args[0] === "exec" && args.includes("gymbeam-caddy")) process.exit(0);
if (args[0] === "exec" && args.includes("bodycast-db-prod") && joined.includes("psql")) {
  emit(String(process.env.BODYCAST_FAKE_PG_BACKENDS ?? "0") + "\\n");
  process.exit(0);
}
process.exit(2);
`;
  writeFileSync(path.join(bin, "docker"), fakeDocker, { mode: 0o755 });
  writeFileSync(path.join(bin, "timeout"), "#!/usr/bin/env bash\nshift\nexec \"$@\"\n", { mode: 0o755 });
  const routeScript = `source "$1"; bodycast_render_route_header "$2"; printf '%s\\n' '    respond "BodyCast is temporarily unavailable while the model is updated." 503' '}'`;
  const routeResult = spawnSync(bashExecutable, ["-c", routeScript, "route-render", path.resolve("scripts/production-route-primitives.sh"), "release-maintenance-test"], {
    cwd: process.cwd(),
    env: { ...process.env, APP_HOST: appHost, BODYCAST_ISOLATED_REHEARSAL: "1", BODYCAST_REHEARSAL_HTTPS_PORT: "8443" },
    encoding: "utf8",
  });
  if (routeResult.status !== 0) throw new Error(`Could not render maintenance fixture: ${routeResult.stderr}`);
  writeFileSync(path.join(routes, "bodycast.caddy"), routeResult.stdout);
  return { root, bin, routes, dockerPath };
}

function runDrain(f, overrides = {}) {
  const env = {
    ...process.env,
    PATH: `${toBashPath(f.bin)}:${process.env.PATH}`,
    APP_HOST: appHost,
    CADDY_ROUTES_PATH: toBashPath(f.routes),
    BODYCAST_ISOLATED_REHEARSAL: "1",
    BODYCAST_REHEARSAL_HTTPS_PORT: "8443",
    BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID: appId,
    BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID: appImage,
    BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA: releaseSha,
    BODYCAST_EXPECTED_ISOLATED_APP_HEALTH: "healthy",
    ...overrides,
  };
  return spawnSync(bashExecutable, [toBashPath(f.dockerPath), overrides.MODE ?? "--report-preserved-app-isolated"], {
    cwd: process.cwd(), env, encoding: "utf8", timeout: 15_000,
  });
}

describe("preserved isolated app writer drain", () => {
  it.skipIf(!bashAvailable)("reports the exact still-running app only after route, network, and database-session gates pass", () => {
    const f = fixture();
    const result = runDrain(f);

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const topology = JSON.parse(result.stdout);
    expect(topology).toMatchObject({
      schemaVersion: 1,
      contract: "bodycast-compose-internal-db-isolated-old-app-v1",
      ready: true,
      app: { containerId: appId, imageId: appImage, releaseSha, state: "running-isolated", health: "unhealthy",
        preMaintenanceHealth: "healthy", databaseNetworkAttached: false },
      backendNetwork: { containers: ["bodycast-db-prod"] },
      routeFile: { servingResponse: false, maintenanceResponse: true, containsReverseProxy: false },
      postgresActivity: { otherClientBackendCount: 0 },
    });
    expect(evaluateProductionWriterTopology(topology).ready).toBe(true);
    expect(result.stdout).not.toContain("TEST_PASSWORD");
    expect(result.stdout).not.toContain("pg_stat_activity");

    const asserted = runDrain(f, { MODE: "--assert-preserved-app-isolated" });
    expect(asserted.status, `${asserted.stdout}\n${asserted.stderr}`).toBe(0);
    expect(asserted.stdout).toContain("exact captured app remains running but isolated");
  });

  it.skipIf(!bashAvailable)("fails closed on an app still connected, a changed identity, or a remaining DB client session", () => {
    for (const overrides of [
      [{ BODYCAST_FAKE_APP_NETWORKS: "bodycast-backend-prod\nbodycast-shared-proxy\n" }, /still attached/],
      [{ BODYCAST_FAKE_APP_SHA: "e".repeat(40) }, /exact captured immutable/],
      [{ BODYCAST_FAKE_PG_BACKENDS: "1", BODYCAST_ISOLATED_APP_DRAIN_TIMEOUT_SECONDS: "1" }, /other client sessions/],
      [{ BODYCAST_FAKE_DB_HEALTH: "unhealthy" }, /healthy or its identity\/topology/],
      [{ BODYCAST_FAKE_DB_NETWORKS: "bodycast-backend-prod\nextra-network\n" }, /healthy or its identity\/topology/],
      [{ BODYCAST_FAKE_BACKEND_CONTAINERS: "bodycast-db-prod\nunknown-client\n" }, /unapproved client container/],
    ]) {
      const [overridesMap, expectedError] = overrides;
      const f = fixture();
      const result = runDrain(f, overridesMap);
      expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(result.stdout).not.toContain('"ready":true');
      expect(result.stderr).toMatch(expectedError);
      expect(`${result.stdout}${result.stderr}`).not.toContain("TEST_PASSWORD");
    }
  }, 20_000);

  it.skipIf(!bashAvailable)("requires captured healthy pre-maintenance identity and exact maintenance routing", () => {
    const missingIdentity = fixture();
    const missing = runDrain(missingIdentity, { BODYCAST_EXPECTED_ISOLATED_APP_HEALTH: "" });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("Exact pre-maintenance app identity evidence");

    const badRoute = fixture();
    writeFileSync(path.join(badRoute.routes, "bodycast.caddy"), "reverse_proxy unknown:3000\\n");
    const routeResult = runDrain(badRoute);
    expect(routeResult.status).not.toBe(0);
    expect(routeResult.stderr).toContain("exact maintenance-only route");
  });
});
