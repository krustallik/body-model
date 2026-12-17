import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { bashAvailable, bashExecutable, toBashPath } from "./helpers/production-release-cutover-fixture.ts";
import { evaluateProductionWriterTopology } from "../scripts/production-writer-drain.mjs";
import { capturePreviousAppProvenance, serializePreviousAppProvenance } from "../scripts/production-previous-app-provenance.mjs";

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
  const productionRepo = path.join(root, "production-checkout");
  const networkStatePath = path.join(root, "network-state");
  const compatibilityReportPath = path.join(root, "database-report.json");
  const dockerTracePath = path.join(root, "docker-trace.jsonl");
  mkdirSync(bin);
  mkdirSync(routes);
  mkdirSync(productionRepo);
  const dockerPath = path.resolve("scripts/production-writer-drain.sh");
  const fakeDocker = `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const joined = args.join(" ");
const target = args.at(-1);
const emit = (value) => process.stdout.write(value);
// A stale default slot has a different container ID than the captured app, as after a release moved
// traffic to bodycast-app-candidate. Inspecting the wrong slot name must therefore fail the identity check.
const appIdFor = (name) => name === "bodycast-app-prod" && process.env.BODYCAST_FAKE_PROD_IS_STALE === "1"
  ? "9".repeat(64) : (process.env.BODYCAST_FAKE_APP_ID ?? "${appId}");
const networkState = process.env.BODYCAST_FAKE_NETWORK_STATE_FILE && existsSync(process.env.BODYCAST_FAKE_NETWORK_STATE_FILE)
  ? readFileSync(process.env.BODYCAST_FAKE_NETWORK_STATE_FILE, "utf8").trim() : "";
if (process.env.BODYCAST_FAKE_DOCKER_TRACE) appendFileSync(process.env.BODYCAST_FAKE_DOCKER_TRACE, JSON.stringify({ args, target }) + "\\n");
if (args[0] === "info") process.exit(0);
if (args[0] === "ps") {
  const nameFilter = args.find((arg) => arg.startsWith("name=^"));
  const listed = nameFilter ? nameFilter.slice(nameFilter.lastIndexOf("/") + 1, -1) : "bodycast-app-prod";
  emit(process.env.BODYCAST_FAKE_APP_PRESENT === "0" ? "" : listed + "\\n");
  process.exit(0);
}
if (args[0] === "compose") {
  emit(JSON.stringify({ services: { migrate: { environment: { DATABASE_URL: "postgresql://bodycast:TEST_PASSWORD@db:5432/bodycast" } } } }));
  process.exit(0);
}
if (args[0] === "inspect") {
  const format = args[2] ?? "";
  const isDb = target === "bodycast-db-prod";
  if (!isDb && target === (process.env.BODYCAST_FAKE_APP_ID ?? "${appId}") && format === "{{.Name}}") {
    emit(process.env.BODYCAST_FAKE_APP_NAME ?? "/bodycast-app-prod");
    process.exit(0);
  }
  if (isDb && format.includes("{{.Id}}|{{.Name}}|{{with index .NetworkSettings.Networks")) {
    emit("${dbId}|/bodycast-db-prod|172.20.0.2\\n");
    process.exit(0);
  }
  if (!isDb && format.includes("|")) {
    const connected = networkState === "connected";
    const values = ["${appId}", process.env.BODYCAST_FAKE_APP_IMAGE ?? "${appImage}", process.env.BODYCAST_FAKE_APP_SHA ?? "${releaseSha}",
      process.env.BODYCAST_FAKE_APP_STATUS ?? "running"];
    if (format.includes("{{if .State.Health}}")) values.push(connected ? "healthy" : process.env.BODYCAST_FAKE_APP_HEALTH ?? "unhealthy");
    if (format.includes("HostConfig.RestartPolicy.Name")) values.push("unless-stopped");
    emit(values.join("|"));
    process.exit(0);
  }
  const values = [
    ["{{.Id}}", isDb ? "${dbId}" : appIdFor(target)],
    ["{{.Image}}", process.env.BODYCAST_FAKE_APP_IMAGE ?? "${appImage}"],
    ["{{.State.Status}}", isDb ? "running" : process.env.BODYCAST_FAKE_APP_STATUS ?? "running"],
    ["{{.HostConfig.RestartPolicy.Name}}", "unless-stopped"],
    ["org.bodycast.release-sha", process.env.BODYCAST_FAKE_APP_SHA ?? "${releaseSha}"],
    ["{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}", isDb ? process.env.BODYCAST_FAKE_DB_HEALTH ?? "healthy" : (networkState === "connected" ? "healthy" : process.env.BODYCAST_FAKE_APP_HEALTH ?? "unhealthy")],
    ["{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}", isDb ? process.env.BODYCAST_FAKE_DB_NETWORKS ?? "bodycast-backend-prod\\n" : (networkState === "connected" ? "bodycast-backend-prod\\nbodycast-shared-proxy\\n" : networkState === "disconnected" || process.env.BODYCAST_FAKE_APP_DISCONNECTED === "1" ? "bodycast-shared-proxy\\n" : process.env.BODYCAST_FAKE_APP_NETWORKS ?? "bodycast-shared-proxy\\n")],
    ["{{with index .NetworkSettings.Networks \\\"bodycast-backend-prod\\\"}}{{.IPAddress}}{{end}}", process.env.BODYCAST_FAKE_APP_IP ?? "172.20.0.5"],
  ];
  const match = values.find(([needle]) => format.includes(needle));
  if (!match) process.exit(2);
  emit(match[1]);
  process.exit(0);
}
if (args[0] === "port") process.exit(0);
if (args[0] === "network" && args[1] === "inspect") {
  const connected = networkState === "connected";
  emit(process.env.BODYCAST_FAKE_BACKEND_CONTAINERS ?? (connected ? "bodycast-app-prod\\nbodycast-db-prod\\n" : "bodycast-db-prod\\n"));
  process.exit(0);
}
if (args[0] === "exec" && args.includes("gymbeam-caddy")) process.exit(0);
if (args[0] === "exec" && args.includes("bodycast-db-prod") && joined.includes("psql")) {
  let sql = "";
  for await (const chunk of process.stdin) sql += chunk;
  if (sql.includes("pg_terminate_backend")) {
    if (process.env.BODYCAST_FAKE_DOCKER_TRACE) appendFileSync(process.env.BODYCAST_FAKE_DOCKER_TRACE, JSON.stringify({ terminationSql: sql }) + "\\n");
    const reusedPeerPid = process.env.BODYCAST_FAKE_REUSED_IP_PEER?.split(":", 1)[0];
    emit(reusedPeerPid && sql.includes("(" + reusedPeerPid + ",") ? "t\\nt\\n" : process.env.BODYCAST_FAKE_TERMINATION_RESULTS ?? "t\\n");
  }
  else if (sql.includes("client_addr IS DISTINCT FROM")) emit(process.env.BODYCAST_FAKE_PG_SESSION_INVENTORY ?? "0|\\n");
  else if (sql.includes("SELECT json_build_object(")) {
    const report = readFileSync(process.env.BODYCAST_FAKE_DB_REPORT_FILE, "utf8");
    emit(report);
  }
  else if (sql.includes("xact_start IS NOT NULL")) emit(String(process.env.BODYCAST_FAKE_PG_ACTIVE_TRANSACTIONS ?? "0") + "\\n");
  else emit(String(process.env.BODYCAST_FAKE_PG_BACKENDS ?? "0") + "\\n");
  process.exit(0);
}
if (args[0] === "network" && args[1] === "disconnect") {
  if (process.env.BODYCAST_FAKE_NETWORK_DISCONNECT_FILE) appendFileSync(process.env.BODYCAST_FAKE_NETWORK_DISCONNECT_FILE, "disconnect\\n");
  writeFileSync(process.env.BODYCAST_FAKE_NETWORK_STATE_FILE, "disconnected\\n");
  process.exit(0);
}
if (args[0] === "network" && args[1] === "connect") {
  writeFileSync(process.env.BODYCAST_FAKE_NETWORK_STATE_FILE, "connected\\n");
  process.exit(0);
}
process.exit(2);
`;
  writeFileSync(path.join(bin, "docker"), fakeDocker, { mode: 0o755 });
  writeFileSync(path.join(bin, "curl"), `#!/usr/bin/env bash
headers=""; body=""
while (($#)); do
  case "$1" in
    --dump-header) headers="$2"; shift 2 ;;
    --output) body="$2"; shift 2 ;;
    *) shift ;;
  esac
done
printf 'HTTP/2 503\\r\\nCache-Control: no-store\\r\\nX-BodyCast-Deploy-Maintenance: release-maintenance-test\\r\\n\\r\\n' > "$headers"
printf 'BodyCast is temporarily unavailable while the model is updated.' > "$body"
printf '503'
`, { mode: 0o755 });
  writeFileSync(path.join(bin, "timeout"), "#!/usr/bin/env bash\nshift\nexec \"$@\"\n", { mode: 0o755 });
  const routeScript = `source "$1"; bodycast_render_route_header "$2"; printf '%s\\n' '    respond "BodyCast is temporarily unavailable while the model is updated." 503' '}'`;
  const routeResult = spawnSync(bashExecutable, ["-c", routeScript, "route-render", path.resolve("scripts/production-route-primitives.sh"), "release-maintenance-test"], {
    cwd: process.cwd(),
    env: { ...process.env, APP_HOST: appHost, BODYCAST_ISOLATED_REHEARSAL: "1", BODYCAST_REHEARSAL_HTTPS_PORT: "8443" },
    encoding: "utf8",
  });
  if (routeResult.status !== 0) throw new Error(`Could not render maintenance fixture: ${routeResult.stderr}`);
  writeFileSync(path.join(routes, "bodycast.caddy"), routeResult.stdout);
  return { root, bin, routes, productionRepo, dockerPath, networkStatePath, compatibilityReportPath, dockerTracePath };
}

function runDrain(f, overrides = {}) {
  const env = {
    ...process.env,
    FIXTURE_BIN: toBashPath(f.bin),
    "BASH_FUNC_curl%%": '() { "$FIXTURE_BIN/curl" "$@"; }',
    PATH: `${toBashPath(f.bin)}:${process.env.PATH}`,
    APP_HOST: appHost,
    CADDY_ROUTES_PATH: toBashPath(f.routes),
    BODYCAST_ISOLATED_REHEARSAL: "1",
    BODYCAST_REHEARSAL_HTTPS_PORT: "8443",
    BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID: appId,
    BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID: appImage,
    BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA: releaseSha,
    BODYCAST_EXPECTED_ISOLATED_APP_HEALTH: "healthy",
    BODYCAST_FAKE_NETWORK_STATE_FILE: toBashPath(f.networkStatePath),
    BODYCAST_FAKE_DB_REPORT_FILE: toBashPath(f.compatibilityReportPath),
    BODYCAST_FAKE_DOCKER_TRACE: toBashPath(f.dockerTracePath),
    // The deployed workflow runs archived tooling outside the checked-out repo.
    // Recovery ancestry must use this canonical checkout, not the staged tools dir.
    BODYCAST_PRODUCTION_REPO_ROOT: toBashPath(f.productionRepo),
    ...overrides,
  };
  return spawnSync(bashExecutable, [toBashPath(f.dockerPath), overrides.MODE ?? "--report-preserved-app-isolated"], {
    cwd: process.cwd(), env, encoding: "utf8", timeout: 15_000,
  });
}

function writePreviousAppCapture(f) {
  execFileSync("git", ["init", f.productionRepo], { stdio: "ignore" });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "BodyCast Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "BodyCast Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test",
    GIT_AUTHOR_DATE: "2026-12-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-01T00:00:00Z" };
  const git = (...args) => execFileSync("git", ["-C", f.productionRepo, ...args], { encoding: "utf8", env: gitEnv }).trim();
  const emptyTree = git("mktree");
  const capturedTargetSha = git("commit-tree", emptyTree, "-m", "captured preflight SHA");
  const requestedTargetSha = git("commit-tree", emptyTree, "-p", capturedTargetSha, "-m", "retry release SHA");
  git("symbolic-ref", "HEAD", "refs/heads/captured");
  git("update-ref", "refs/heads/captured", capturedTargetSha);
  git("update-ref", "refs/heads/main", requestedTargetSha);
  const databaseReport = {
    identity: { database: "bodycast", databaseOid: 16384, clusterSystemIdentifier: "7419276301947620311",
      role: "bodycast", serverVersion: "17.5", serverAddress: "172.20.0.2", serverPort: 5432 },
    migrations: [{ name: "20261001_baseline", checksum: "e".repeat(64), startedAt: "2026-10-01T00:00:00.000Z",
      finishedAt: "2026-10-01T00:01:00.000Z", rolledBackAt: null, logsFingerprint: "f".repeat(32) }],
    objects: [{ name: "DailyModelState", present: true, kind: "table", signature: "columns-v1" }],
  };
  const container = {
    Id: appId, Image: appImage,
    Config: { Labels: { "org.bodycast.release-sha": releaseSha }, Env: ["NODE_ENV=production"], Entrypoint: ["node"],
      Cmd: ["server.js"], User: "node", WorkingDir: "/app", Healthcheck: { Test: ["CMD", "wget"] },
      ExposedPorts: { "3000/tcp": {} } },
    HostConfig: { Binds: [], Mounts: [], PortBindings: {}, RestartPolicy: { Name: "unless-stopped" } },
    Mounts: [], NetworkSettings: { Networks: { "bodycast-backend-prod": {}, "bodycast-shared-proxy": {} } },
    State: { Status: "running", Health: { Status: "healthy" } },
  };
  const record = capturePreviousAppProvenance({ container, databaseReport, targetSha: capturedTargetSha });
  writeFileSync(f.compatibilityReportPath, `${JSON.stringify(databaseReport)}\n`);
  writeFileSync(path.join(f.productionRepo, ".git", "bodycast-production-pre-ddl-release"), serializePreviousAppProvenance(record), { mode: 0o600 });
  return requestedTargetSha;
}

describe("preserved isolated app writer drain", { timeout: 60_000 }, () => {
  it.skipIf(!bashAvailable)("inspects the captured candidate slot instead of the stale default slot", () => {
    const f = fixture();
    const result = runDrain(f, { BODYCAST_FAKE_APP_NAME: "bodycast-app-candidate", BODYCAST_FAKE_PROD_IS_STALE: "1" });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(JSON.parse(result.stdout).app).toMatchObject({ name: "bodycast-app-candidate", containerId: appId });
  });

  it.skipIf(!bashAvailable)("still fails closed when the supplied identity resolves to an unapproved container", () => {
    const f = fixture();
    const result = runDrain(f, { BODYCAST_FAKE_APP_NAME: "unreviewed-container", BODYCAST_FAKE_PROD_IS_STALE: "1" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("The preserved app is not the exact captured immutable running container.");
  });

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

  it.skipIf(!bashAvailable)("names observed and expected PostgreSQL network members when pre-maintenance topology blocks on an unknown client", () => {
    const f = fixture();
    const result = runDrain(f, {
      MODE: "--pre-maintenance-report",
      BODYCAST_FAKE_BACKEND_CONTAINERS: "bodycast-db-prod\nunknown-client\n",
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(result.stderr).toContain("unknown or unapproved client container");
    expect(result.stderr).toContain("observed members: bodycast-db-prod,unknown-client");
    expect(result.stderr).toMatch(/expected members: [A-Za-z0-9_.,-]+\)/);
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
      if (overridesMap.BODYCAST_FAKE_BACKEND_CONTAINERS) {
        expect(result.stderr).toContain("observed members: bodycast-db-prod,unknown-client");
      }
      expect(`${result.stdout}${result.stderr}`).not.toContain("TEST_PASSWORD");
    }
  }, 120_000);

  it.skipIf(!bashAvailable)("rejects slot lookup when the immutable captured app ID does not match", () => {
    const f = fixture();
    const result = runDrain(f, { BODYCAST_FAKE_APP_ID: "e".repeat(64) });

    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('"ready":true');
    expect(existsSync(f.networkStatePath)).toBe(false);
  });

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

  it.skipIf(!bashAvailable)("does not detach the prior app while a PostgreSQL transaction is still active", () => {
    const f = fixture();
    writePreviousAppCapture(f);
    const disconnectFile = path.join(f.root, "network-disconnect.log");
    const result = runDrain(f, {
      MODE: "--isolate-preserved-app",
      BODYCAST_FAKE_APP_HEALTH: "healthy",
      BODYCAST_FAKE_APP_NETWORKS: "bodycast-backend-prod\nbodycast-shared-proxy\n",
      BODYCAST_FAKE_PG_ACTIVE_TRANSACTIONS: "1",
      BODYCAST_ISOLATED_APP_DRAIN_TIMEOUT_SECONDS: "1",
      BODYCAST_FAKE_NETWORK_DISCONNECT_FILE: disconnectFile,
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(result.stderr).toContain("transactions did not become quiescent");
    expect(result.stderr).not.toContain("Could not inspect PostgreSQL transactions");
    expect(existsSync(disconnectFile)).toBe(false);
  }, 15_000);

  it.skipIf(!bashAvailable)("terminates only idle DB sessions from the exact captured app after transaction drain", () => {
    const f = fixture();
    writePreviousAppCapture(f);
    const disconnectFile = path.join(f.root, "network-disconnect.log");
    const result = runDrain(f, {
      MODE: "--isolate-preserved-app",
      BODYCAST_FAKE_APP_HEALTH: "healthy",
      BODYCAST_FAKE_APP_NETWORKS: "bodycast-backend-prod\nbodycast-shared-proxy\n",
      BODYCAST_FAKE_PG_SESSION_INVENTORY: "0|4321:2026-12-06T04:05:06.123456Z;4322:2026-12-06T04:07:08.654321Z\n",
      BODYCAST_FAKE_TERMINATION_RESULTS: "t\nt\n",
      BODYCAST_FAKE_NETWORK_DISCONNECT_FILE: disconnectFile,
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("The exact captured app remains running");
    expect(readFileSync(disconnectFile, "utf8")).toBe("disconnect\n");
  }, 15_000);

  it.skipIf(!bashAvailable)("leaves captured-app and unknown sessions untouched when attribution is not exact", () => {
    const f = fixture();
    writePreviousAppCapture(f);
    const disconnectFile = path.join(f.root, "network-disconnect.log");
    const result = runDrain(f, {
      MODE: "--isolate-preserved-app",
      BODYCAST_FAKE_APP_HEALTH: "healthy",
      BODYCAST_FAKE_APP_NETWORKS: "bodycast-backend-prod\nbodycast-shared-proxy\n",
      BODYCAST_FAKE_PG_SESSION_INVENTORY: "1|\n",
      BODYCAST_FAKE_TERMINATION_RESULTS: "t\n",
      BODYCAST_FAKE_NETWORK_DISCONNECT_FILE: disconnectFile,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("active or unrecognized client sessions; none were terminated");
    expect(existsSync(disconnectFile)).toBe(false);
  }, 15_000);

  it.skipIf(!bashAvailable)("never terminates a peer that reuses the captured app IP after network disconnect", () => {
    const f = fixture();
    writePreviousAppCapture(f);
    const result = runDrain(f, {
      MODE: "--isolate-preserved-app",
      BODYCAST_FAKE_APP_HEALTH: "healthy",
      BODYCAST_FAKE_APP_NETWORKS: "bodycast-backend-prod\nbodycast-shared-proxy\n",
      BODYCAST_FAKE_PG_SESSION_INVENTORY: "0|4321:2026-12-06T04:05:06.123456Z\n",
      BODYCAST_FAKE_PG_BACKENDS: "1",
      BODYCAST_FAKE_REUSED_IP_PEER: "9876:2026-12-06T04:08:09.000001Z",
      BODYCAST_FAKE_NETWORK_DISCONNECT_FILE: path.join(f.root, "network-disconnect.log"),
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("still has client sessions");
    const termination = readFileSync(f.dockerTracePath, "utf8").split(/\r?\n/)
      .filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.terminationSql)?.terminationSql;
    expect(termination).toContain("(4321, '2026-12-06T04:05:06.123456Z'::timestamptz)");
    expect(termination).not.toContain("9876");
  }, 15_000);

  it.skipIf(!bashAvailable)("reconnects the captured app only while the public route is maintenance and schema digests match", () => {
    const f = fixture();
    const targetSha = writePreviousAppCapture(f);
    const result = runDrain(f, {
      MODE: "--restore-captured-app-network",
      BODYCAST_DEPLOY_SHA: targetSha,
      BODYCAST_FAKE_APP_DISCONNECTED: "1",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("reattached and healthy behind confirmed maintenance");
    expect(existsSync(f.networkStatePath)).toBe(true);
  }, 15_000);

  it.skipIf(!bashAvailable)("keeps the captured app isolated when the database schema differs from its capture", () => {
    const f = fixture();
    const targetSha = writePreviousAppCapture(f);
    const report = JSON.parse(readFileSync(f.compatibilityReportPath, "utf8"));
    report.objects[0].signature = "changed-schema-v2";
    writeFileSync(f.compatibilityReportPath, `${JSON.stringify(report)}\n`);

    const result = runDrain(f, {
      MODE: "--restore-captured-app-network",
      BODYCAST_DEPLOY_SHA: targetSha,
      BODYCAST_FAKE_APP_DISCONNECTED: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Database identity, migration history, or schema differs");
    expect(existsSync(f.networkStatePath)).toBe(false);
  }, 15_000);

  it.skipIf(!bashAvailable)("does not restore the app for an unrelated requested release SHA", () => {
    const f = fixture();
    writePreviousAppCapture(f);

    const result = runDrain(f, {
      MODE: "--restore-captured-app-network",
      BODYCAST_DEPLOY_SHA: "f".repeat(40),
      BODYCAST_FAKE_APP_DISCONNECTED: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Captured recovery release SHA is not an ancestor");
    expect(existsSync(f.networkStatePath)).toBe(false);
  }, 15_000);
});


describe("pre-maintenance shell membership allowance", () => {
  it.skipIf(!bashAvailable)("allows only the verified healthy non-serving slot and rejects unknown clients", () => {
    const script = readFileSync(path.resolve("scripts/production-writer-drain.sh"), "utf8");
    const start = script.indexOf("  # The other reviewed slot may remain attached");
    const end = script.indexOf("  if (( ${#blockers[@]} > 0 )); then", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = script.slice(start, end);
    const run = (health, restart, extra = "", upstream = "bodycast-app-candidate") => spawnSync(bashExecutable, ["-c", `
      APP_CONTAINER=bodycast-app-candidate; route_upstream="$1"; DB_CONTAINER=bodycast-db-prod; DB_NETWORK=bodycast-backend-prod
      app_state=running; worker_networks=bodycast-backend-prod; serving_response=true; maintenance_response=false; contains_reverse_proxy=true
      backend_containers="bodycast-app-candidate,bodycast-app-prod,bodycast-app-worker-prod,bodycast-db-prod$4"; blockers=()
      docker() { case "$3" in
        *'.Id'* ) printf '%064d' 0;; *'.Image'* ) printf 'sha256:%064d' 0;; *'release-sha'* ) printf '%040d' 0;;
        *'.State.Status'* ) printf running;; *'.State.Health'* ) printf '%s' "$HEALTH";; *'RestartPolicy'* ) printf '%s' "$RESTART";; esac; }
      HEALTH="$2"; RESTART="$3"
      ${block}
      if (( \${#blockers[@]} )); then printf '%s\\n' "\${blockers[@]}"; exit 1; fi
    `, "fixture", upstream, health, restart, extra], { encoding: "utf8" });
    expect(run("healthy", "unless-stopped").status).toBe(0);
    for (const result of [run("unhealthy", "unless-stopped"), run("healthy", "no"), run("healthy", "unless-stopped", "", "bodycast-app-prod"), run("healthy", "unless-stopped", ",unknown-client")]) {
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("unknown or unapproved client container");
    }
  });
});
