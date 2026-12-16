import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CANDIDATE_IMAGE_ID, PREVIOUS_SHA, PREVIOUS_IMAGE_ID, WRONG_IMAGE_ID, bashAvailable, createFixture, maintenanceRoute, runFixture, servingRoute, appState, toBashPath } from "./helpers/production-release-cutover-fixture";
import { capturePreviousAppProvenance, parsePreviousAppProvenance, serializePreviousAppProvenance } from "../scripts/production-previous-app-provenance.mjs";

function seedCapturedPreviousRelease(fixture: ReturnType<typeof createFixture>, options: {
  targetSha?: string;
  imagePin?: string;
} = {}) {
  const report = JSON.parse(readFileSync(path.join(fixture.root, "previous-db-report.json"), "utf8"));
  const [container] = JSON.parse(readFileSync(path.join(fixture.root, "app-inspect.json"), "utf8"));
  const targetSha = options.targetSha ?? fixture.candidateSha;
  const record = capturePreviousAppProvenance({ container, databaseReport: report, targetSha, imagePin: options.imagePin ?? null });
  const recordPath = path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release");
  writeFileSync(recordPath, serializePreviousAppProvenance(record), { mode: 0o600 });
  execFileSync(fixture.bash, ["--noprofile", "--norc", "-c", `chmod 600 "${toBashPath(recordPath)}"`], { env: fixture.env, stdio: "ignore" });
  writeFileSync(path.join(fixture.root, "app-present"), "false\n");
  writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
  if (options.imagePin) {
    const pinSuffix = options.imagePin.replace("bodycast-app:rollback-preflight-", "");
    writeFileSync(path.join(fixture.root, `image-rollback-preflight-${pinSuffix}`), `${PREVIOUS_IMAGE_ID}\n`);
  } else {
    writeFileSync(path.join(fixture.root, "image-rollback"), `${PREVIOUS_IMAGE_ID}\n`);
  }
  execFileSync("git", ["push", "origin", `${fixture.advanceSha}:refs/heads/main`], { cwd: fixture.repo, stdio: "ignore" });
  execFileSync("git", ["checkout", "--detach", "--force", fixture.advanceSha], { cwd: fixture.repo, stdio: "ignore" });
  return { record, recordPath };
}

function findForbiddenDatabaseContainerOperations(dockerLog: string): string[] {
  const composeLifecycleActions = new Set(["up", "down", "start", "stop", "restart", "rm", "create", "kill", "pause", "unpause"]);
  const composeExecutionActions = new Set(["exec", "run"]);
  const directReadOnlyActions = new Set(["inspect", "ps", "logs", "stats", "port"]);
  return dockerLog.split(/\r?\n/).filter((command) => {
    const args = command.trim().split(/\s+/).filter(Boolean);
    if (!args.length) return false;
    if (args[0] === "compose") {
      const composeArgs = args.slice(1);
      const actionIndex = composeArgs.findIndex((arg) => composeLifecycleActions.has(arg));
      if (actionIndex >= 0) {
        const targets = composeArgs.slice(actionIndex + 1).filter((arg) => !arg.startsWith("-"));
        return targets.length === 0 || targets.includes("db") || targets.includes("bodycast-db-prod");
      }
      const targetsDatabase = args.includes("db") || args.includes("bodycast-db-prod");
      return targetsDatabase && composeArgs.some((arg) => composeExecutionActions.has(arg));
    }
    const action = args[0] === "container" ? args[1] : args[0];
    if (!args.includes("bodycast-db-prod") || directReadOnlyActions.has(action ?? "")) return false;
    if (action === "exec") {
      const guardedReadOnlyPsql = command.includes("PGOPTIONS=-c default_transaction_read_only=on")
        && command.includes("statement_timeout=")
        && command.includes("lock_timeout=")
        && command.includes("psql")
        && command.includes("ON_ERROR_STOP=1");
      return !guardedReadOnlyPsql;
    }
    return true;
  });
}

function expectNoDatabaseContainerMutation(dockerLog: string) {
  const databaseMutations = findForbiddenDatabaseContainerOperations(dockerLog);
  expect(databaseMutations).toEqual([]);
}

function replaceCurrentAppAndDatabase(fixture: ReturnType<typeof createFixture>) {
  const appImageId = `sha256:${"b".repeat(64)}`;
  const appContainerId = "f".repeat(64);
  writeFileSync(path.join(fixture.root, "app-image-id"), `${appImageId}\n`);
  writeFileSync(path.join(fixture.root, "app-container-id"), `${appContainerId}\n`);
  writeFileSync(path.join(fixture.root, "app-sha"), `${"2".repeat(40)}\n`);
  writeFileSync(path.join(fixture.root, "app-present"), "true\n");
  const [container] = JSON.parse(readFileSync(path.join(fixture.root, "app-inspect.json"), "utf8"));
  container.Id = appContainerId;
  container.Image = appImageId;
  container.Config.Labels["org.bodycast.release-sha"] = "2".repeat(40);
  container.State.Status = "running";
  writeFileSync(path.join(fixture.root, "app-inspect.json"), `${JSON.stringify([container])}\n`);
  const databaseReport = JSON.parse(readFileSync(path.join(fixture.root, "previous-db-report.json"), "utf8"));
  databaseReport.objects[0].signature = "new live schema before the V4 republication migrations";
  writeFileSync(path.join(fixture.root, "previous-db-report.json"), `${JSON.stringify(databaseReport)}\n`);
  return { appImageId, appContainerId };
}

describe("maintenance-first deploy fail-closed checks", () => {
  it.each([
    "compose -f docker-compose.prod.yml exec db psql -c UPDATE",
    "compose -f docker-compose.prod.yml run db psql -c UPDATE",
    "compose -f docker-compose.prod.yml down",
    "stop --time 0 bodycast-db-prod",
    "container stop --time 0 bodycast-db-prod",
    "update --restart unless-stopped bodycast-db-prod",
    "rename bodycast-db-prod bodycast-db-prod-old",
  ])("classifies database-targeting Docker operation as a forbidden no-op effect: %s", (command) => {
    expect(findForbiddenDatabaseContainerOperations(command)).toEqual([command]);
  });

  it("allows read-only inspection of the existing database container", () => {
    expect(findForbiddenDatabaseContainerOperations("inspect --format {{.State.Health.Status}} bodycast-db-prod")).toEqual([]);
  });

  it("allows only the explicitly read-only PostgreSQL compatibility probe", () => {
    const guarded = "exec -i --env PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=5000 bodycast-db-prod sh -c exec psql --set=ON_ERROR_STOP=1";
    expect(findForbiddenDatabaseContainerOperations(guarded)).toEqual([]);
    expect(findForbiddenDatabaseContainerOperations("exec bodycast-db-prod psql -c UPDATE")).toEqual(["exec bodycast-db-prod psql -c UPDATE"]);
  });

  it.skipIf(!bashAvailable)("confirms the attempt-marked 503 before capturing and stopping the previous app", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const maintenanceProbeAt = events.findIndex((event) => event.startsWith("public-probe:503:https://bodycast.example.test/"));
    const captureAt = events.indexOf("capture-app-container-id");
    const pinAt = events.indexOf(`image-tag:${PREVIOUS_IMAGE_ID}:bodycast-app:deploy-rollback`);
    const appBuildAt = events.findIndex((event) => event.startsWith(`image-tag:bodycast-app:${fixture.candidateSha}:`));
    const stopAt = events.indexOf("compose-stop-app");
    expect(maintenanceProbeAt).toBeGreaterThan(-1);
    expect(captureAt).toBeGreaterThan(maintenanceProbeAt);
    expect(pinAt).toBeGreaterThan(captureAt);
    expect(appBuildAt).toBeGreaterThan(pinAt);
    expect(stopAt).toBeGreaterThan(appBuildAt);
    expect(events).toContain("schema-preflight-no-deps");
    expect(events).toContain(`ci-migrator-image-alias-removed:bodycast-migrator:${fixture.candidateSha}`);
    expect(events).not.toContain("forbidden-db-start");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("up -d db");
    expect(dockerLog).toContain("run --rm --no-deps --entrypoint npx migrate prisma migrate status");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).toContain(
      `${PREVIOUS_IMAGE_ID} bodycast-app:deploy-rollback`,
    );
    expect(existsSync(path.join(fixture.root, "image-deploy-rollback"))).toBe(true);
    expect(readFileSync(path.join(fixture.root, "image-deploy-rollback"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
  }, 30_000);

  it.skipIf(!bashAvailable)("skips app replacement for a duplicate healthy exact SHA after schema checks", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);
    writeFileSync(path.join(fixture.root, "app-image-id"), `${CANDIDATE_IMAGE_ID}\n`);
    writeFileSync(path.join(fixture.root, "image-latest"), `${CANDIDATE_IMAGE_ID}\n`);
    const beforeRoute = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("app, database, and route changes are skipped");
    expect(appState(fixture)).toEqual({ sha: fixture.candidateSha, imageId: CANDIDATE_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(beforeRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("schema-preflight-no-deps");
    expect(events).not.toContain("unified-v4-check");
    expect(readFileSync(path.join(fixture.root, "main-fetch-count"), "utf8").trim()).toBe("3");
    expect(events).not.toContain("atomic-live-route-replacement:bodycast.caddy");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain(`image inspect --format {{ index .Config.Labels "org.bodycast.release-sha" }} bodycast-migrator:${fixture.candidateSha}`);
    expect(dockerLog).not.toMatch(/compose -f docker-compose\.prod\.yml --profile tools build migrate/);
    expect(dockerLog).not.toMatch(/compose -f docker-compose\.prod\.yml build app/);
    expect(dockerLog).not.toMatch(/prisma migrate deploy|unified-v4-activate-replay\.mjs/);
    expectNoDatabaseContainerMutation(dockerLog);
    expect(existsSync(path.join(fixture.root, "image-deploy-rollback"))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects the duplicate-deploy no-op if canonical main advances during its final freshness check", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);
    writeFileSync(path.join(fixture.root, "app-image-id"), `${CANDIDATE_IMAGE_ID}\n`);
    writeFileSync(path.join(fixture.root, "image-latest"), `${CANDIDATE_IMAGE_ID}\n`);
    const beforeRoute = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      ADVANCE_ON_MAIN_FETCH_NUMBER: "3",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Refusing stale release SHA");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(beforeRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(appState(fixture)).toEqual({ sha: fixture.candidateSha, imageId: CANDIDATE_IMAGE_ID, status: "healthy", present: "true" });
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("main-advanced");
    expect(events).not.toContain("atomic-live-route-replacement:bodycast.caddy");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toMatch(/prisma migrate deploy|unified-v4-activate-replay\.mjs/);
    expectNoDatabaseContainerMutation(dockerLog);
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the prior app running when its exact image cannot be pinned before candidate build", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      FAIL_DEPLOY_ROLLBACK_TAG: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Could not pin the exact previous app image");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("image-tag-deploy-rollback-failed");
    expect(events).not.toContain("compose-build-app");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("up -d --no-deps --force-recreate app");
    expect(dockerLog).not.toContain("prisma migrate deploy");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the prior app running when its immutable image is unavailable before pinning", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      MISSING_PREVIOUS_IMAGE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("The exact previous app image is unavailable");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("compose-build-app");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("image tag");
    expect(dockerLog).not.toContain("up -d --no-deps --force-recreate app");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects a rollback tag that does not resolve to the prior immutable image", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      MISMATCH_DEPLOY_ROLLBACK_TAG: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("The deploy rollback pin does not match the captured immutable image ID");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("compose-build-app");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the serving app and route intact if the exact-SHA CI image cannot load", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      FAIL_CI_IMAGE_LOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("ci-image-load");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("up --no-build -d --no-deps --force-recreate app");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects a CI image labelled for a different SHA before serving-state changes", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      CI_IMAGE_LABEL_SHA: PREVIOUS_SHA,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Loaded CI image is not labelled for the exact deployment SHA.");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("compose-stop-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects an exact-SHA migrator image label mismatch before serving-state changes", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      CI_MIGRATOR_IMAGE_LABEL_SHA: PREVIOUS_SHA,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Loaded CI migrator image is not labelled for the exact deployment SHA.");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("compose-stop-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the prior serving app untouched when main advances while loading exact-SHA CI images", () => {
    const fixture = createFixture();
    const beforeRoute = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      ADVANCE_ON_CI_IMAGE_LOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Refusing stale release SHA");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(beforeRoute);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("main-advanced");
    expect(events).not.toContain("atomic-live-route-replacement:bodycast.caddy");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("up -d --no-deps --force-recreate app");
  }, 30_000);

  it.skipIf(!bashAvailable)("blocks maintenance publication when main advances on the final freshness fetch immediately before route replacement", () => {
    const fixture = createFixture();
    const beforeRoute = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      ADVANCE_ON_MAIN_FETCH_NUMBER: "4",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Refusing stale release SHA");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(beforeRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("main-advanced");
    expect(readFileSync(path.join(fixture.root, "main-fetch-count"), "utf8").trim()).toBe("4");
    expect(events).toContain("maintenance-route-validation");
    expect(events).not.toContain("atomic-live-route-replacement:bodycast.caddy");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("reports maintenance publication as unconfirmed when Caddy reload and the public probe fail", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      FAIL_MAINTENANCE_RELOAD: "1",
      FAIL_MAINTENANCE_PROBE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain('respond "BodyCast is temporarily unavailable while the model is updated." 503');
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(appState(fixture)).toMatchObject({ sha: PREVIOUS_SHA, status: "healthy", present: "true" });
    expect(result.stderr).toContain("maintenance route file was published, but external maintenance is unconfirmed");
    expect(result.stderr).not.toContain("previous app was not stopped or replaced");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("atomic-live-route-replacement:bodycast.caddy");
    expect(events).toContain("caddy-reload-failed:maintenance");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("fails before maintenance when the existing DB is unavailable", () => {
    const fixture = createFixture();
    const beforeRoute = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      FAIL_DB_INSPECT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("deploy will not start it");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(beforeRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("up -d db");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps Docker discovery failures UNKNOWN after maintenance and never assumes old-app absence", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      FAIL_DOCKER_PS: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("app presence is UNKNOWN, not absent");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).not.toContain("reverse_proxy");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("docker-ps-failed");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("up -d --no-deps --force-recreate app");
  }, 30_000);

  it.skipIf(!bashAvailable)("does not replace an app when Docker inspect leaves its state UNKNOWN during maintenance operation", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      FAIL_DOCKER_APP_INSPECT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("app state is UNKNOWN");
    expect(appState(fixture)).toMatchObject({ status: "exited", present: "true" });
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("rm --force app");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the app running behind confirmed maintenance when versioned provenance capture fails", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
      FAIL_DOCKER_APP_INSPECT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("prior app image/runtime or read-only database migration/schema/data snapshot could not be verified");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("public-probe:503:https://bodycast.example.test/");
    expect(events).not.toContain("compose-stop-app");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("image tag");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the app running behind maintenance when the read-only compatibility query fails", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
      FAIL_PREVIOUS_DB_SNAPSHOT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("synthetic read-only compatibility snapshot failure");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("previous-app-compatibility-snapshot-failed");
    expect(events).not.toContain("compose-stop-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("captures previous-app schema provenance without admitting migration, then stops the app before full writer drain", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const maintenanceProbeAt = events.findIndex((event) => event.startsWith("public-probe:503:"));
    const compatibilitySnapshotAt = events.indexOf("previous-app-compatibility-snapshot");
    const stopAt = events.indexOf("compose-stop-app");
    const removeAt = events.indexOf("compose-remove-app");
    const writerDrainAt = events.lastIndexOf("writer-drain-topology-check");
    expect(maintenanceProbeAt).toBeGreaterThan(-1);
    expect(compatibilitySnapshotAt).toBeGreaterThan(maintenanceProbeAt);
    expect(events).toContain("previous-app-compatibility-sql-validated");
    expect(stopAt).toBeGreaterThan(compatibilitySnapshotAt);
    expect(removeAt).toBeGreaterThan(stopAt);
    expect(writerDrainAt).toBeGreaterThan(removeAt);
    expect(appState(fixture)).toMatchObject({ status: "exited", present: "false" });
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("config --format json");
    expect(dockerLog).toContain("PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=5000");
    const provenanceSource = readFileSync(path.resolve("scripts/production-previous-app-provenance.mjs"), "utf8");
    expect(provenanceSource).toContain('"--previous-app-compatibility-snapshot", "bodycast-db-prod"');
    expect(provenanceSource).not.toContain('"--preflight", "bodycast-db-prod"');
    expect(readFileSync(path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release"), "utf8"))
      .toContain(`targetSha=${fixture.candidateSha}`);
    expect(result.stdout).toContain("PostgreSQL writers are drained");
  }, 30_000);

  it.skipIf(!bashAvailable).each([
    { imagePin: null, pinFile: "image-rollback" },
    { imagePin: "bodycast-app:rollback-preflight-40123456790-1", pinFile: "image-rollback-preflight-40123456790-1" },
  ])("refreshes an existing pre-DDL capture when current app and database provenance still match ($imagePin)", ({ imagePin, pinFile }) => {
    const fixture = createFixture();
    const recordPath = path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release");
    const report = JSON.parse(readFileSync(path.join(fixture.root, "previous-db-report.json"), "utf8"));
    const [originalContainer] = JSON.parse(readFileSync(path.join(fixture.root, "app-inspect.json"), "utf8"));
    const originalRecord = capturePreviousAppProvenance({
      container: originalContainer,
      databaseReport: report,
      targetSha: PREVIOUS_SHA,
      imagePin,
    });
    writeFileSync(recordPath, serializePreviousAppProvenance(originalRecord), { mode: 0o600 });
    const resumedContainerId = "d".repeat(64);
    writeFileSync(path.join(fixture.root, "app-container-id"), `${resumedContainerId}\n`);
    writeFileSync(path.join(fixture.root, "app-inspect.json"), JSON.stringify([{
      ...originalContainer,
      Id: resumedContainerId,
    }]) + "\n");
    writeFileSync(path.join(fixture.root, pinFile), `${PREVIOUS_IMAGE_ID}\n`);

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
      BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ID: "123456",
      BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ATTEMPT: "2",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const refreshed = parsePreviousAppProvenance(readFileSync(recordPath, "utf8"));
    expect(refreshed).toMatchObject({
      targetSha: fixture.candidateSha,
      previousImageId: PREVIOUS_IMAGE_ID,
      previousContainerId: resumedContainerId,
      preDdlDatabaseIdentityDigest: originalRecord.preDdlDatabaseIdentityDigest,
      preDdlMigrationHistoryDigest: originalRecord.preDdlMigrationHistoryDigest,
      preDdlSchemaInventoryDigest: originalRecord.preDdlSchemaInventoryDigest,
      preDdlDatabaseCompatibilityDigest: originalRecord.preDdlDatabaseCompatibilityDigest,
    });
    expect(refreshed.previousImagePin).toBe("bodycast-app:rollback-preflight-123456-2");
    expect(readFileSync(path.join(fixture.root, pinFile), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "image-rollback-preflight-123456-2"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.repo, ".git", `bodycast-production-pre-ddl-release.archive-${fixture.candidateSha}-123456-2`), "utf8"))
      .toContain(`targetSha=${PREVIOUS_SHA}`);
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("previous-app-compatibility-snapshot");
    expect(appState(fixture)).toMatchObject({ status: "exited", present: "false" });
  }, 30_000);

  it.skipIf(!bashAvailable)("refreshes a prior-app capture when only its target release SHA is stale", () => {
    const fixture = createFixture();
    const recordPath = path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release");
    const archivePath = path.join(fixture.repo, ".git", `bodycast-production-pre-ddl-release.archive-${fixture.candidateSha}-123456-2`);
    const report = JSON.parse(readFileSync(path.join(fixture.root, "previous-db-report.json"), "utf8"));
    const [container] = JSON.parse(readFileSync(path.join(fixture.root, "app-inspect.json"), "utf8"));
    const oldImagePin = "bodycast-app:rollback-preflight-40123456790-1";
    const oldCapture = serializePreviousAppProvenance(capturePreviousAppProvenance({
      container,
      databaseReport: report,
      targetSha: PREVIOUS_SHA,
      imagePin: oldImagePin,
    }));
    writeFileSync(recordPath, oldCapture, { mode: 0o600 });
    writeFileSync(path.join(fixture.root, "image-rollback-preflight-40123456790-1"), `${PREVIOUS_IMAGE_ID}\n`);

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
      BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ID: "123456",
      BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ATTEMPT: "2",
      ASSERT_CAPTURE_BEFORE_STOP: "1",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const refreshed = parsePreviousAppProvenance(readFileSync(recordPath, "utf8"));
    expect(refreshed).toMatchObject({
      targetSha: fixture.candidateSha,
      previousImageId: PREVIOUS_IMAGE_ID,
      previousContainerId: container.Id,
      previousImagePin: "bodycast-app:rollback-preflight-123456-2",
      preDdlDatabaseIdentityDigest: capturePreviousAppProvenance({ container, databaseReport: report, targetSha: PREVIOUS_SHA }).preDdlDatabaseIdentityDigest,
    });
    expect(readFileSync(archivePath, "utf8")).toBe(oldCapture);
    expect(readFileSync(path.join(fixture.root, "image-rollback-preflight-123456-2"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("capture-and-pin-verified-before-stop");
    expect(appState(fixture)).toMatchObject({ status: "exited", present: "false" });
  }, 30_000);

  it.skipIf(!bashAvailable)("archives and rebases stale pre-DDL provenance only for allowlisted current-app and schema changes", () => {
    const fixture = createFixture();
    const recordPath = path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release");
    const archivePath = path.join(fixture.repo, ".git", `bodycast-production-pre-ddl-release.archive-${fixture.candidateSha}-123456-2`);
    const report = JSON.parse(readFileSync(path.join(fixture.root, "previous-db-report.json"), "utf8"));
    const [originalContainer] = JSON.parse(readFileSync(path.join(fixture.root, "app-inspect.json"), "utf8"));
    const oldImagePin = "bodycast-app:rollback-preflight-40123456790-1";
    const oldCapture = serializePreviousAppProvenance(capturePreviousAppProvenance({
      container: originalContainer,
      databaseReport: report,
      targetSha: PREVIOUS_SHA,
      imagePin: oldImagePin,
    }));
    writeFileSync(recordPath, oldCapture, { mode: 0o600 });
    writeFileSync(path.join(fixture.root, "image-rollback-preflight-40123456790-1"), `${PREVIOUS_IMAGE_ID}\n`);
    const current = replaceCurrentAppAndDatabase(fixture);
    writeFileSync(path.join(fixture.root, "app-restart"), "unless-stopped\n");

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
      BODYCAST_PRESERVE_PRIOR_APP: "0",
      BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ID: "123456",
      BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ATTEMPT: "2",
      ASSERT_CAPTURE_BEFORE_STOP: "1",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const refreshed = parsePreviousAppProvenance(readFileSync(recordPath, "utf8"));
    expect(refreshed).toMatchObject({
      targetSha: fixture.candidateSha,
      previousImageId: current.appImageId,
      previousContainerId: current.appContainerId,
      previousImagePin: "bodycast-app:rollback-preflight-123456-2",
      preDdlDatabaseIdentityDigest: capturePreviousAppProvenance({
        container: originalContainer,
        databaseReport: report,
        targetSha: PREVIOUS_SHA,
      }).preDdlDatabaseIdentityDigest,
    });
    expect(refreshed.preDdlSchemaInventoryDigest).not.toBe(
      capturePreviousAppProvenance({ container: originalContainer, databaseReport: report, targetSha: PREVIOUS_SHA }).preDdlSchemaInventoryDigest,
    );
    expect(readFileSync(archivePath, "utf8")).toBe(oldCapture);
    expect(readFileSync(path.join(fixture.root, "image-rollback-preflight-40123456790-1"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "image-rollback-preflight-123456-2"), "utf8").trim()).toBe(current.appImageId);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(appState(fixture)).toMatchObject({ status: "exited", present: "false" });
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("capture-and-pin-verified-before-stop");
  }, 30_000);

  it.skipIf(!bashAvailable)("preserves an existing pre-DDL capture when fresh database provenance differs", () => {
    const fixture = createFixture();
    const recordPath = path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release");
    const reportPath = path.join(fixture.root, "previous-db-report.json");
    const originalReport = JSON.parse(readFileSync(reportPath, "utf8"));
    const [container] = JSON.parse(readFileSync(path.join(fixture.root, "app-inspect.json"), "utf8"));
    const originalRecord = capturePreviousAppProvenance({
      container,
      databaseReport: originalReport,
      targetSha: PREVIOUS_SHA,
    });
    const originalCapture = serializePreviousAppProvenance(originalRecord);
    writeFileSync(recordPath, originalCapture, { mode: 0o600 });
    writeFileSync(path.join(fixture.root, "image-rollback"), `${PREVIOUS_IMAGE_ID}\n`);
    writeFileSync(reportPath, JSON.stringify({
      ...originalReport,
      identity: { ...originalReport.identity, database: "unexpected-database-identity" },
    }) + "\n");

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("differs in non-refreshable fields");
    expect(result.stderr).toContain("preDdlDatabaseIdentityDigest");
    expect(readFileSync(recordPath, "utf8")).toBe(originalCapture);
    expect(readFileSync(path.join(fixture.root, "image-rollback"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(appState(fixture)).toMatchObject({ status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("compose-stop-app");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the serving app and route untouched when the migration pre-maintenance DB probe fails", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.repo, "scripts", "production-db-target.sh"),
      "#!/usr/bin/env bash\nprintf '%s\\n' pre-maintenance-db-probe-failed >&2\nexit 71\n", { mode: 0o755 });
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_PRODUCTION_MIGRATION_MANIFEST_ID: "active-energy-unified-v2",
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("pre-maintenance-db-probe-failed");
    expect(appState(fixture)).toMatchObject({ status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("live-route-mutation:maintenance");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain(`image-tag:${PREVIOUS_IMAGE_ID}:bodycast-app:rollback`);
  }, 30_000);

  it.skipIf(!bashAvailable)("stops the serving candidate and background worker before maintenance when the candidate is the serving slot", () => {
    const fixture = createFixture();
    // Traffic is served from bodycast-app-candidate and bodycast-app-prod is absent. Before this fix, maintenance
    // looked only at bodycast-app-prod, stopped nothing, and left the candidate and its worker on the database network.
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), servingRoute("bodycast-app-candidate"));
    writeFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "bodycast-app-candidate\n");
    writeFileSync(path.join(fixture.root, "app-present"), "false\n");
    writeFileSync(path.join(fixture.root, "candidate-app-present"), "true\n");
    writeFileSync(path.join(fixture.root, "candidate-app-status"), "healthy\n");
    writeFileSync(path.join(fixture.root, "worker-present"), "true\n");
    writeFileSync(path.join(fixture.root, "worker-status"), "running\n");
    writeFileSync(path.join(fixture.root, "worker-restart"), "unless-stopped\n");
    writeFileSync(path.join(fixture.root, "worker-networks"), "bodycast-backend-prod\n");

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split("\n");
    expect(events).toContain("worker-restart-disabled");
    expect(events).toContain("worker-stop-confirmed");
    expect(events).toContain("compose-stop-app-candidate");
    expect(events).toContain("worker-network-disconnected");
    expect(events.indexOf("worker-stop-confirmed")).toBeLessThan(events.indexOf("worker-network-disconnected"));
    expect(events.indexOf("compose-stop-app-candidate")).toBeLessThan(events.indexOf("worker-stop-confirmed"));
    expect(readFileSync(path.join(fixture.root, "worker-networks"), "utf8").trim()).toBe("");
    expect(events).not.toContain("compose-stop-app");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("false");
    expect(readFileSync(path.join(fixture.root, "worker-status"), "utf8").trim()).toBe("exited");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).not.toContain("reverse_proxy");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps maintenance and fails closed when another DB-network client remains after stopping the old app", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh maintenance", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_CAPTURE_PRE_DDL_RELEASE: "1",
      FAIL_UNKNOWN_NETWORK_CLIENT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("internal database network contains an unknown or unapproved client container");
    expect(appState(fixture)).toMatchObject({ status: "exited", present: "false" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).not.toContain("reverse_proxy");
  }, 30_000);



});
