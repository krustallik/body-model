import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bashAvailable, maintenanceRoute, createFixture, runFixture, runFixtureAsync, stagedCandidatePath, assertStageOutsideLiveRoutes, assertNoWatcherServingBeforeAtomicPublish, CANDIDATE_CONTAINER_ID, PREVIOUS_CONTAINER_ID, PREVIOUS_IMAGE_ID, PREVIOUS_SHA, PRODUCTION_DB_ENDPOINT_IDENTITY, PRODUCTION_DB_IDENTITY, servingRoute } from "./helpers/production-release-cutover-fixture";

const AUDIT_RETENTION_BASELINE = JSON.stringify({ schemaVersion: 1, capturedAt: "2026-10-22T20:00:00.000Z",
  rowCount: 0, maxId: 0, rowXor: "0".repeat(64) });
const AUDIT_PRUNE_EVENTS = JSON.stringify([{ schemaVersion: 1, referenceAt: "2026-10-22T20:01:00.000Z",
  cutoffAt: "2026-09-22T20:01:00.000Z", deletedRowCount: 0, deletedRowXor: "0".repeat(64),
  newestDeletedReceivedAt: null }]);

function prepareTrainingServeFixture() {
  const fixture = createFixture();
  execFileSync(fixture.realGit, ["-C", fixture.repo, "config", "core.autocrlf", "false"]);
  const migrationPath = "prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql";
  const absoluteMigrationPath = path.join(fixture.repo, migrationPath);
  mkdirSync(path.dirname(absoluteMigrationPath), { recursive: true });
  execFileSync(fixture.realGit, ["-C", fixture.repo, "checkout", "-B", "main", fixture.candidateSha], { stdio: "ignore" });
  writeFileSync(absoluteMigrationPath, "-- Training release identity fixture\n");
  for (let index = 1; index < 74; index += 1) {
    const name = `20250000000000_fixture_${String(index).padStart(3, "0")}`;
    const fixtureMigration = path.join(fixture.repo, "prisma", "migrations", name, "migration.sql");
    mkdirSync(path.dirname(fixtureMigration), { recursive: true });
    writeFileSync(fixtureMigration, `-- fixture migration ${index}\n`);
  }
  execFileSync(fixture.realGit, ["-C", fixture.repo, "add", "prisma/migrations"]);
  execFileSync(fixture.realGit, ["-C", fixture.repo, "commit", "-m", "fixture Training release"], { stdio: "ignore" });
  const trainingReleaseSha = execFileSync(fixture.realGit, ["-C", fixture.repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  execFileSync(fixture.realGit, ["-C", fixture.repo, "push", "origin", "main"], { stdio: "ignore" });
  writeFileSync(path.join(fixture.repo, "advance-after-training.txt"), "new main tip\n");
  execFileSync(fixture.realGit, ["-C", fixture.repo, "add", "advance-after-training.txt"]);
  execFileSync(fixture.realGit, ["-C", fixture.repo, "commit", "-m", "advance Training main"], { stdio: "ignore" });
  const advancedMainSha = execFileSync(fixture.realGit, ["-C", fixture.repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  execFileSync(fixture.realGit, ["-C", fixture.repo, "push", "origin", `${advancedMainSha}:refs/heads/training-advance`], { stdio: "ignore" });
  fixture.env.ADVANCE_SHA = advancedMainSha;
  execFileSync(fixture.realGit, ["-C", fixture.repo, "checkout", "--detach", trainingReleaseSha], { stdio: "ignore" });

  writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
  writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
  writeFileSync(path.join(fixture.root, "app-sha"), trainingReleaseSha + "\n");
  writeFileSync(path.join(fixture.root, "app-image-id"), fixture.env.CANDIDATE_IMAGE_ID + "\n");
  writeFileSync(path.join(fixture.root, "image-latest"), fixture.env.CANDIDATE_IMAGE_ID + "\n");
  const markerDirectory = path.join(fixture.repo, ".git", "bodycast-production-release-marker");
  mkdirSync(markerDirectory, { recursive: true });
  const markerPath = path.join(markerDirectory, "marker");
  writeFileSync(markerPath, [
    "schemaVersion=3",
    "manifestId=training-mutation-ledger-refresh-queue-v1",
    "migrationOriginSha=" + trainingReleaseSha,
    "deploySha=" + trainingReleaseSha,
    "state=app-ready",
    "workflowRunId=40123456790",
    "workflowRunAttempt=1",
    "authorizationId=training-migration-authorization-01",
    "lineageDigest=" + "b".repeat(64),
    "spawnState=started",
    "sourceMarkerDigest=" + "c".repeat(64),
    "compatibilityDigest=" + "d".repeat(64),
    "",
  ].join("\n"));
  writeFileSync(path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release"), [
    `targetSha=${trainingReleaseSha}`,
    `previousImageId=${fixture.env.PREVIOUS_IMAGE_ID}`,
    "previousImagePin=bodycast-app:rollback",
    "",
  ].join("\n"));
  writeFileSync(path.join(fixture.root, "image-rollback"), `${fixture.env.PREVIOUS_IMAGE_ID}\n`);
  return { fixture, trainingReleaseSha, advancedMainSha, markerPath };
}

function prepareBlueGreenServingFixture() {
  const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
  const previousAppSha = fixture.candidateSha;
  rmSync(markerPath, { force: true });
  writeFileSync(path.join(fixture.routes, "bodycast.caddy"), servingRoute());
  writeFileSync(path.join(fixture.root, "active-route"), "serving\n");
  writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);
  writeFileSync(path.join(fixture.root, "app-image-id"), `${PREVIOUS_IMAGE_ID}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-present"), "true\n");
  writeFileSync(path.join(fixture.root, "candidate-app-sha"), `${trainingReleaseSha}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-image-id"), `${fixture.env.CANDIDATE_IMAGE_ID}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-container-id"), `${CANDIDATE_CONTAINER_ID}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-status"), "healthy\n");
  writeFileSync(path.join(fixture.root, "candidate-app-restart"), "always\n");
  fixture.env.CANDIDATE_SHA = trainingReleaseSha;
  fixture.env.ADVANCE_SHA = trainingReleaseSha;
  fixture.env.PREVIOUS_APP_RELEASE_SHA = previousAppSha;
  fixture.candidateSha = trainingReleaseSha;
  fixture.env.CANDIDATE_CONTAINER_ID = CANDIDATE_CONTAINER_ID;
  return fixture;
}

function prepareBlueGreenAuthServingFixture() {
  const fixture = prepareBlueGreenServingFixture();
  for (const migration of ["20261025000000_auth_test_001", "20261025000001_auth_test_002", "20261025000002_auth_test_003"]) {
    const migrationFile = path.join(fixture.repo, "prisma", "migrations", migration, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    writeFileSync(migrationFile, `-- ${migration}\n`);
  }
  const markerPath = path.join(fixture.repo, ".git", "bodycast-production-release-marker", "marker");
  mkdirSync(path.dirname(markerPath), { recursive: true });
  writeFileSync(markerPath, [
    "schemaVersion=3",
    "manifestId=auth-multiuser-v1",
    "migrationOriginSha=18e67d53856af1f4742bbe9626abbd005b70e8bf",
    `deploySha=${fixture.candidateSha}`,
    "state=app-ready",
    "workflowRunId=40123456790",
    "workflowRunAttempt=1",
    "authorizationId=auth-migration-authorization-01",
    `lineageDigest=${"b".repeat(64)}`,
    "spawnState=started",
    `sourceMarkerDigest=${"c".repeat(64)}`,
    `compatibilityDigest=${"d".repeat(64)}`,
    "",
  ].join("\n"));
  return { fixture, markerPath };
}

function blueGreenServeOverrides(fixture: ReturnType<typeof createFixture>, overrides: Record<string, string> = {}) {
  return {
    BODYCAST_DEPLOY_SHA: fixture.candidateSha,
    DEPLOY_SHA: fixture.candidateSha,
    CANDIDATE_SHA: fixture.candidateSha,
    BODYCAST_MIGRATION_FREE_SERVE: "1",
    BODYCAST_BLUE_GREEN_SERVING: "1",
    BODYCAST_MIGRATION_FREE_MARKER_MODE: "none",
    BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
    BODYCAST_EXPECTED_PRISMA_DB_IDENTITY: PRODUCTION_DB_ENDPOINT_IDENTITY,
    BODYCAST_EXPECTED_PREVIOUS_APP_SHA: fixture.env.PREVIOUS_APP_RELEASE_SHA ?? fixture.candidateSha,
    BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID: PREVIOUS_IMAGE_ID,
    BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID: PREVIOUS_CONTAINER_ID,
    BODYCAST_PREVIOUS_APP_UPSTREAM: "bodycast-app-prod",
    BODYCAST_CANDIDATE_APP_UPSTREAM: "bodycast-app-candidate",
    ...overrides,
  };
}

describe("serving-route commit boundary", () => {
  it.skipIf(!bashAvailable)("advances the exact handoff only after candidate health and restores the prior marker bytes on release failure", () => {
    const deploy = readFileSync(path.join(process.cwd(), "scripts", "deploy.sh"), "utf8");
    const cutover = readFileSync(path.join(process.cwd(), "scripts", "production-traffic-cutover.sh"), "utf8");
    const candidateCompose = readFileSync(path.join(process.cwd(), "docker-compose.candidate.prod.yml"), "utf8");
    const instrumentation = readFileSync(path.join(process.cwd(), "src", "instrumentation.ts"), "utf8");
    const health = deploy.indexOf('[[ "$candidate_healthy" == "true" ]]');
    const candidateSha = deploy.indexOf('[[ "$deployed_container_sha" == "$DEPLOY_SHA" ]]', health);
    const candidateImage = deploy.indexOf('[[ "$deployed_container_image_id" == "$candidate_image_id" ]]', candidateSha);
    const markerCapture = deploy.indexOf("capture_migration_free_marker_for_rollback", candidateImage);
    const markerApply = deploy.indexOf('production-schema-deploy-handoff.mjs" --apply', markerCapture);
    const markerReady = deploy.indexOf('write_bodycast_release_marker "$DEPLOY_SHA" app-ready', markerApply);
    const servingCutover = deploy.indexOf('bash "$ROOT_DIR/scripts/production-traffic-cutover.sh" migration-free-serving', markerReady);
    const priorRouteHealth = deploy.indexOf('&& bodycast_probe_public_current_app');
    const markerRestoreAfterFailure = deploy.indexOf('&& restore_migration_free_marker_after_failed_release', priorRouteHealth);
    const routePublish = cutover.indexOf('bodycast_publish_staged_route "$candidate_route_stage"');
    const routeReload = cutover.indexOf('docker exec gymbeam-caddy caddy reload', routePublish);
    const candidateRouteVerify = cutover.indexOf('bodycast_verify_exact_serving_route "$candidate_upstream"', routeReload);
    const candidatePublicProbe = cutover.indexOf('bodycast_probe_public_candidate_observational', candidateRouteVerify);

    expect(candidateSha).toBeGreaterThan(health);
    expect(candidateImage).toBeGreaterThan(candidateSha);
    expect(markerCapture).toBeGreaterThan(candidateImage);
    expect(markerApply).toBeGreaterThan(markerCapture);
    expect(markerReady).toBeGreaterThan(markerApply);
    expect(servingCutover).toBeGreaterThan(markerReady);
    expect(priorRouteHealth).toBeGreaterThan(-1);
    expect(markerRestoreAfterFailure).toBeGreaterThan(priorRouteHealth);
    expect(routePublish).toBeGreaterThan(-1);
    expect(routeReload).toBeGreaterThan(routePublish);
    expect(candidateRouteVerify).toBeGreaterThan(routeReload);
    expect(candidatePublicProbe).toBeGreaterThan(candidateRouteVerify);
    expect(deploy).toContain("restore_migration_free_marker_after_failed_release");
    expect(deploy).toContain('bodycast_verify_exact_serving_route "$previous_upstream"');
    expect(deploy).toContain('docker compose -f "$COMPOSE_FILE" -f "$CANDIDATE_COMPOSE_FILE" --profile candidate');
    expect(candidateCompose).toContain("file: docker-compose.prod.yml\n      service: app");
    expect(candidateCompose).toContain('BODYCAST_DISABLE_BACKGROUND_WORKERS: "1"');
    expect(instrumentation).toContain('environment.NODE_ENV === "production"');
    expect(instrumentation).toContain('process.env.BODYCAST_DISABLE_BACKGROUND_WORKERS !== "1"');
    expect(deploy).toContain("http://127.0.0.1:3000/api/readiness");
    expect(cutover).toContain('if [[ "$blue_green_publish_status" -eq 75 ]]; then');
  });

  it.skipIf(!bashAvailable)("restores a changed marker to its captured exact bytes after an interrupted handoff retry", () => {
    const fixture = createFixture();
    const deploy = readFileSync(path.join(process.cwd(), "scripts", "deploy.sh"), "utf8");
    const captureStart = deploy.indexOf("capture_migration_free_marker_for_rollback() {");
    const failureStart = deploy.indexOf("release_failure() {", captureStart);
    expect(captureStart).toBeGreaterThan(-1);
    expect(failureStart).toBeGreaterThan(captureStart);
    const markerHelpers = deploy.slice(captureStart, failureStart);
    const harness = [
      'source "scripts/production-release-marker.sh"',
      markerHelpers,
      'BODYCAST_MARKER_FILE_PATH="$BODYCAST_RELEASE_MARKER_PATH"',
      'mkdir -p "$(dirname "$BODYCAST_MARKER_FILE_PATH")"',
      'printf "schemaVersion=1\\nmanifestId=active-energy-unified-v2\\nreleaseSha=%s\\nstate=app-ready\\n" "$PREVIOUS_SHA" > "$BODYCAST_MARKER_FILE_PATH"',
      'BODYCAST_MARKER_RELEASE_SHA="$PREVIOUS_SHA"',
      'BODYCAST_MARKER_STATE=app-ready',
      'blue_green_serving=true',
      'migration_free_marker_mode=auth',
      'DEPLOY_SHA="$CANDIDATE_SHA"',
      'capture_migration_free_marker_for_rollback',
      'printf "schemaVersion=1\\nmanifestId=active-energy-unified-v2\\nreleaseSha=%s\\nstate=app-ready\\n" "$CANDIDATE_SHA" > "$BODYCAST_MARKER_FILE_PATH"',
      'restore_migration_free_marker_after_failed_release',
      'grep -Fqx "releaseSha=$PREVIOUS_SHA" "$BODYCAST_MARKER_FILE_PATH"',
      'grep -Fqx "state=app-ready" "$BODYCAST_MARKER_FILE_PATH"',
      '[[ -z "$migration_free_marker_backup" ]]',
    ].join("\n");
    writeFileSync(path.join(fixture.repo, "scripts", "marker-rollback-harness.sh"), harness);
    const result = runFixture(fixture, "bash scripts/marker-rollback-harness.sh", { PREVIOUS_SHA });

    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toContain("Prior migration-free handoff marker SHA/state/digest was restored exactly.");
  });

  it.skipIf(!bashAvailable)("does not block a healthy app-only candidate on Profile 1 currentness", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { FAIL_TRAINING_REFRESH_CURRENT_WAIT: "1" }));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("training-refresh-current-timeout");
    expect(events).not.toContain("training-refresh-current");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).toContain("caddy-reload:serving");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("--assert-prisma-database-identity");
    expect(dockerLog).not.toContain("--wait-training-refresh-current");
    expect(dockerLog).not.toContain("--hold-currentness-fence");
  }, 30_000);

  it.skipIf(!bashAvailable)("switches to a healthy candidate while retaining the old app as a rollback target", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture));

    expect(result.status).toBe(0);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "candidate-app-status"), "utf8").trim()).toBe("healthy");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("training-refresh-current");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("unified-v4-fence-committed");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).toContain("--assert-prisma-database-identity");
  }, 30_000);

  it.skipIf(!bashAvailable)("probes anonymous Auth access before committing a blue-green candidate route", () => {
    const { fixture, markerPath } = prepareBlueGreenAuthServingFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
        PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
      }));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(path.dirname(fixture.routes)).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(0);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/login");
    expect(events).toContain("public-probe:401:https://bodycast.example.test/api/v1/days?limit=1");
    expect(result.stdout).toContain("BODYCAST_AUTH_HISTORY_ANONYMOUS=unauthorized");
  }, 30_000);

  it.skipIf(!bashAvailable)("restores the prior route when a blue-green Auth candidate exposes anonymous history", () => {
    const { fixture } = prepareBlueGreenAuthServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
        PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
        AUTH_CANDIDATE_PRIVATE_API_UNEXPECTED_200: "1",
      }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Auth candidate did not keep anonymous Training history access protected.");
    expect(result.stderr).toContain("Prior app route was restored and confirmed healthy after the candidate probe failed.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/api/v1/days?limit=1");
    expect(events.match(/caddy-reload:serving/g)).toHaveLength(2);
  }, 30_000);

  it.skipIf(!bashAvailable)("recovers the saved prior route when an Auth rollback route replacement fails", () => {
    const { fixture } = prepareBlueGreenAuthServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const first = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
        PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
        AUTH_CANDIDATE_PRIVATE_API_UNEXPECTED_200: "1",
        FAIL_BLUE_GREEN_PRIOR_ROUTE_PUBLISH: "1",
      }));
    const routeParent = path.dirname(fixture.routes);
    const unresolvedMarker = path.join(routeParent, ".bodycast-route-unknown");

    expect(first.status).not.toBe(0);
    expect(first.stderr).toContain("Blue-green route state is UNKNOWN");
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(existsSync(unresolvedMarker)).toBe(true);
    expect(readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(1);

    const recovered = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });

    expect(recovered.status, `${recovered.stdout}\n${recovered.stderr}`).toBe(0);
    expect(recovered.stderr).toContain("Restored the sole exact staged prior route");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(existsSync(unresolvedMarker)).toBe(false);
    expect(readdirSync(routeParent).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
  }, 30_000);

  it.skipIf(!bashAvailable)("blocks staged-route reconciliation when Auth rollback could not persist its unknown-route marker", () => {
    const { fixture } = prepareBlueGreenAuthServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const first = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
        PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
        AUTH_CANDIDATE_PRIVATE_API_UNEXPECTED_200: "1",
        FAIL_BLUE_GREEN_PRIOR_ROUTE_PUBLISH: "1",
        FAIL_UNKNOWN_ROUTE_SENTINEL: "1",
      }));
    const routeParent = path.dirname(fixture.routes);
    const unresolvedMarker = path.join(routeParent, ".bodycast-route-unknown");
    const stageFiles = () => readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."));

    expect(first.status).not.toBe(0);
    expect(first.stderr).toContain("unresolved route sentinel could not be confirmed");
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(existsSync(unresolvedMarker)).toBe(false);
    expect(stageFiles()).toHaveLength(1);

    const reloadCountBeforeRetry = (readFileSync(path.join(fixture.root, "events.log"), "utf8").match(/caddy-reload:/g) ?? []).length;
    const retry = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    const eventsAfterRetry = readFileSync(path.join(fixture.root, "events.log"), "utf8");

    expect(retry.status, `${retry.stdout}\n${retry.stderr}`).not.toBe(0);
    expect(retry.stderr).toContain("A staged route exists without its unresolved marker");
    expect((eventsAfterRetry.match(/caddy-reload:/g) ?? []).length).toBe(reloadCountBeforeRetry);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-candidate");
    expect(existsSync(unresolvedMarker)).toBe(false);
    expect(stageFiles()).toHaveLength(1);
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps an Auth candidate blocked when its saved prior route stage is missing", () => {
    const { fixture } = prepareBlueGreenAuthServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const routeParent = path.dirname(fixture.routes);
    const unresolvedMarker = path.join(routeParent, ".bodycast-route-unknown");
    const first = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
        PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
        AUTH_CANDIDATE_PRIVATE_API_UNEXPECTED_200: "1",
        FAIL_BLUE_GREEN_PRIOR_ROUTE_PUBLISH: "1",
      }));
    const stages = readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."));

    expect(first.status).not.toBe(0);
    expect(existsSync(unresolvedMarker)).toBe(true);
    expect(stages).toHaveLength(1);
    rmSync(path.join(routeParent, stages[0]), { force: true });
    const reloadCountBeforeRetry = (readFileSync(path.join(fixture.root, "events.log"), "utf8").match(/caddy-reload:/g) ?? []).length;
    const retry = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    const eventsAfterRetry = readFileSync(path.join(fixture.root, "events.log"), "utf8");

    expect(retry.status, `${retry.stdout}\n${retry.stderr}`).not.toBe(0);
    expect(retry.stderr).toContain("The unresolved route marker has no saved prior route");
    expect((eventsAfterRetry.match(/caddy-reload:/g) ?? []).length).toBe(reloadCountBeforeRetry);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-candidate");
    expect(existsSync(unresolvedMarker)).toBe(true);
    expect(readdirSync(routeParent).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("leaves no stale Blue-Green route stage before the next slot-selection retry", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routeParent = path.dirname(fixture.routes);
    const stageFiles = () => readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."));
    const deployOverrides = blueGreenServeOverrides(fixture, {
      BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
      BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
      BODYCAST_NON_SERVING_DEPLOY: "1",
    });
    const first = runFixture(fixture, "bash scripts/deploy.sh", deployOverrides);

    expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(stageFiles()).toHaveLength(0);

    const second = runFixture(fixture, "bash scripts/deploy.sh", deployOverrides);
    expect(second.status, `${second.stdout}\n${second.stderr}`).not.toBe(0);
    expect(second.stderr).toContain("Reverse slot rotation is blocked until Stage 1E installs and verifies the dedicated worker owner.");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(stageFiles()).toHaveLength(0);
  }, 30_000);

  it.skipIf(!bashAvailable)("preserves a verified candidate route and marker when post-cutover route-stage cleanup fails", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routeParent = path.dirname(fixture.routes);
    const stageFiles = () => readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."));
    const result = runFixture(fixture, "bash scripts/deploy.sh", blueGreenServeOverrides(fixture, {
      BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
      BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
      BODYCAST_NON_SERVING_DEPLOY: "1",
      FAIL_BLUE_GREEN_ROUTE_STAGE_CLEANUP: "1",
    }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Candidate route is committed and publicly healthy; preserving its handoff marker, both app slots, and recovery evidence after the post-cutover failure.");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    expect(stageFiles()).toHaveLength(1);
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8"))
      .toContain("blue-green-route-stage-cleanup-failed");
  }, 30_000);

  it.skipIf(!bashAvailable)("preserves the candidate Auth marker when its loaded route fails probes and prior-route rollback is unconfirmed", () => {
    const { fixture, markerPath } = prepareBlueGreenAuthServingFixture();
    const markerBefore = readFileSync(markerPath, "utf8");
    const previousSha = fixture.env.PREVIOUS_APP_RELEASE_SHA!;
    expect(previousSha).not.toBe(fixture.candidateSha);
    expect(markerBefore).toContain(`deploySha=${fixture.candidateSha}`);
    writeFileSync(markerPath, markerBefore.replace(
      `deploySha=${fixture.candidateSha}`,
      `deploySha=${previousSha}`,
    ));
    const priorMarker = readFileSync(markerPath, "utf8");
    expect(priorMarker).toContain(`deploySha=${previousSha}`);
    const result = runFixture(fixture, "bash scripts/deploy.sh", blueGreenServeOverrides(fixture, {
      BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
      BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
      BODYCAST_NON_SERVING_DEPLOY: "1",
      PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
      AUTH_CANDIDATE_PRIVATE_API_UNEXPECTED_200: "1",
      FAIL_BLUE_GREEN_PRIOR_ROUTE_PUBLISH: "1",
      FAIL_BLUE_GREEN_CANDIDATE_PUBLIC_PROBE: "1",
    }));

    const diagnostics = `${result.stdout}\n${result.stderr}\nroute=${readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")}\nevents=${readFileSync(path.join(fixture.root, "events.log"), "utf8")}`;
    expect(result.status, diagnostics).toBe(75);
    expect(result.stderr).toContain("Candidate route remains loaded but a public probe failed; preserving its handoff marker, both app slots, and recovery evidence for recovery.");
    expect(result.stderr).not.toContain("Prior migration-free handoff marker SHA/state/digest was restored exactly.");
    const markerAfter = readFileSync(markerPath, "utf8");
    expect(markerAfter).not.toBe(priorMarker);
    expect(markerAfter).toContain(`deploySha=${fixture.candidateSha}`);
    expect(markerAfter).toContain("state=app-ready");
    const markerBackups = readdirSync(path.dirname(markerPath)).filter((name) => name.startsWith("marker.blue-green-backup."));
    expect(markerBackups).toHaveLength(1);
    expect(readFileSync(path.join(path.dirname(markerPath), markerBackups[0]!), "utf8")).toBe(priorMarker);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "app-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
  }, 30_000);

  it.skipIf(!bashAvailable)("blocks reverse slot rotation until dedicated worker ownership is available", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = servingRoute("bodycast-app-candidate");
    writeFileSync(routePath, servingRoute("bodycast-app-candidate"));
    writeFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "bodycast-app-candidate\n");
    writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);
    writeFileSync(path.join(fixture.root, "app-image-id"), `${fixture.env.CANDIDATE_IMAGE_ID}\n`);
    writeFileSync(path.join(fixture.root, "app-container-id"), `${PREVIOUS_CONTAINER_ID}\n`);
    writeFileSync(path.join(fixture.root, "app-status"), "healthy\n");
    writeFileSync(path.join(fixture.root, "candidate-app-present"), "true\n");
    writeFileSync(path.join(fixture.root, "candidate-app-sha"), `${fixture.env.PREVIOUS_APP_RELEASE_SHA}\n`);
    writeFileSync(path.join(fixture.root, "candidate-app-image-id"), `${PREVIOUS_IMAGE_ID}\n`);
    writeFileSync(path.join(fixture.root, "candidate-app-container-id"), `${CANDIDATE_CONTAINER_ID}\n`);
    writeFileSync(path.join(fixture.root, "candidate-app-status"), "healthy\n");

    const deployResult = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
      BODYCAST_NON_SERVING_DEPLOY: "1",
      BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
    });
    expect(deployResult.status, `${deployResult.stdout}\n${deployResult.stderr}`).not.toBe(0);
    expect(deployResult.stderr).toContain("Reverse slot rotation is blocked until Stage 1E installs and verifies the dedicated worker owner.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toMatch(/compose|image tag|caddy-reload/);

    const directServeResult = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve",
      blueGreenServeOverrides(fixture, {
        BODYCAST_MIGRATION_FREE_SERVE: "0",
        BODYCAST_PREVIOUS_APP_UPSTREAM: "bodycast-app-candidate",
        BODYCAST_CANDIDATE_APP_UPSTREAM: "bodycast-app-prod",
        BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID: CANDIDATE_CONTAINER_ID,
      }));
    expect(directServeResult.status, `${directServeResult.stdout}\n${directServeResult.stderr}`).not.toBe(0);
    expect(directServeResult.stderr).toContain("Reverse slot rotation is blocked until Stage 1E installs and verifies the dedicated worker owner.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toMatch(/compose up|caddy-reload/);

    const cutoverResult = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        BODYCAST_PREVIOUS_APP_UPSTREAM: "bodycast-app-candidate",
        BODYCAST_CANDIDATE_APP_UPSTREAM: "bodycast-app-prod",
        BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID: CANDIDATE_CONTAINER_ID,
      }));
    expect(cutoverResult.status, `${cutoverResult.stdout}\n${cutoverResult.stderr}`).not.toBe(0);
    expect(cutoverResult.stderr).toContain("Reverse slot rotation is blocked until Stage 1E installs and verifies the dedicated worker owner.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
  }, 30_000);

  it.skipIf(!bashAvailable)("blocks a slot rotation when loaded Caddy and the on-disk route disagree", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const routeBefore = readFileSync(routePath, "utf8");
    const marker = path.join(path.dirname(fixture.routes), ".bodycast-route-unknown");
    writeFileSync(path.join(fixture.root, "candidate-app-present"), "true\n");
    writeFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "bodycast-app-candidate\n");

    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
      BODYCAST_NON_SERVING_DEPLOY: "1",
      BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(result.stderr).toContain("Could not confirm that the loaded Caddy upstream matches the exact on-disk BodyCast route");
    expect(readFileSync(routePath, "utf8")).toBe(routeBefore);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toMatch(/compose|image tag|caddy-reload/);
  }, 30_000);

  it.skipIf(!bashAvailable)("blocks direct cutover while route recovery evidence is unresolved", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const routeBefore = readFileSync(routePath, "utf8");
    writeFileSync(path.join(path.dirname(fixture.routes), ".bodycast-route-unknown"),
      "state=unknown\nreason=blue-green-route-rollback\n");

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture));

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(result.stderr).toContain("Automatic blue-green rotation is blocked because Caddy route state is unresolved");
    expect(readFileSync(routePath, "utf8")).toBe(routeBefore);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("restores the prior serving route after candidate public readiness fails", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { FAIL_BLUE_GREEN_CANDIDATE_PUBLIC_PROBE: "1" }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Candidate route/reload/health postcondition failed; restoring the previous app route.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events.filter((event) => event === "caddy-reload:serving")).toHaveLength(2);
    expect(events).not.toContain("unified-v4-fence-start");
  }, 30_000);

  it.skipIf(!bashAvailable).each([
    { signal: "INT", expectedStatus: 130 },
    { signal: "TERM", expectedStatus: 143 },
  ])("preserves exact prior-route recovery when SIG$signal interrupts blue-green publication", async ({ signal, expectedStatus }) => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const signalPoint = path.join(fixture.root, "events.log.signal-point");
    const interrupted = await runFixtureAsync(fixture, [
      "timeout() {",
      "  if [[ \"$*\" == *\"gymbeam-caddy caddy reload\"* ]] && grep -Fq 'reverse_proxy bodycast-app-candidate:3000' \"$ROUTE_FILE\"; then",
      "    : > \"$EVENT_LOG.signal-point\"",
      `    kill -${signal} "$$"`,
      "  fi",
      "  command timeout \"$@\"",
      "}",
      "export -f timeout",
      "bash scripts/production-traffic-cutover.sh migration-free-serving",
    ].join("\n"), blueGreenServeOverrides(fixture));
    const routeParent = path.dirname(fixture.routes);
    const unresolvedMarker = path.join(routeParent, ".bodycast-route-unknown");

    expect(interrupted.status, `${interrupted.stdout}\n${interrupted.stderr}`).toBe(expectedStatus);
    expect(existsSync(signalPoint)).toBe(true);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    expect(existsSync(unresolvedMarker)).toBe(true);
    expect(readFileSync(unresolvedMarker, "utf8")).toBe("state=unknown\nreason=blue-green-route-rollback\n");
    expect(readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(1);

    const recovered = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });

    expect(recovered.status, `${recovered.stdout}\n${recovered.stderr}`).toBe(0);
    expect(recovered.stderr).toContain("Restored the sole exact staged prior route");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    expect(existsSync(unresolvedMarker)).toBe(false);
    expect(readdirSync(routeParent).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("reconciles an unresolved route before allowing the next slot rotation", () => {
    const fixture = prepareBlueGreenServingFixture();
    const unresolvedRoute = path.join(path.dirname(fixture.routes), ".bodycast-route-unknown");
    const first = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { FAIL_CADDY_RELOAD: "1" }));

    expect(first.status, `${first.stdout}\n${first.stderr}`).not.toBe(0);
    expect(first.stderr).toContain("Blue-green route state is UNKNOWN");
    expect(existsSync(unresolvedRoute)).toBe(true);
    expect(readFileSync(unresolvedRoute, "utf8")).toContain("state=unknown");

    const blockedRetry = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
      BODYCAST_NON_SERVING_DEPLOY: "1",
      BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
      FAIL_CADDY_RELOAD: "1",
    });
    expect(blockedRetry.status).not.toBe(0);
    expect(blockedRetry.stderr).toContain("Caddy route reconciliation did not confirm the exact healthy app");
    expect(existsSync(unresolvedRoute)).toBe(true);
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("compose-up-app-candidate");

    const reconciled = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route; bodycast_current_serving_upstream",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    expect(reconciled.status, `${reconciled.stdout}\n${reconciled.stderr}`).toBe(0);
    expect(reconciled.stdout.trim()).toBe("bodycast-app-prod");
    expect(reconciled.stderr).toContain("Reconciled the loaded Caddy route");
    expect(existsSync(unresolvedRoute)).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("confirms the restored route when unknown-marker persistence fails after rollback", () => {
    const fixture = prepareBlueGreenServingFixture();
    const unresolvedRoute = path.join(path.dirname(fixture.routes), ".bodycast-route-unknown");
    const routeParent = path.dirname(fixture.routes);
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const first = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { FAIL_CADDY_RELOAD: "1", FAIL_UNKNOWN_ROUTE_SENTINEL: "1" }));

    expect(first.status, `${first.stdout}\n${first.stderr}`).not.toBe(0);
    expect(first.stderr).toContain("Blue-green route state is UNKNOWN");
    expect(existsSync(unresolvedRoute)).toBe(false);
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(readdirSync(routeParent).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);

    const reconciled = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route; bodycast_current_serving_upstream",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    expect(reconciled.status, `${reconciled.stdout}\n${reconciled.stderr}`).toBe(0);
    expect(reconciled.stdout.trim()).toBe("bodycast-app-prod");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(existsSync(unresolvedRoute)).toBe(false);
    expect(readdirSync(routeParent).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable || process.platform === "win32")("keeps the release shell alive when a failed fence closes its input pipe", () => {
    const source = readFileSync(path.join(process.cwd(), "scripts", "production-traffic-cutover.sh"), "utf8");
    expect(source).toContain("(printf 'abort\\n' >&\"$fence_input_fd\") 2>/dev/null || true");
    expect(source).toContain("if ! (printf 'route-committed\\n' >&\"$fence_input_fd\"); then");

    const script = [
      "set -Eeuo pipefail",
      "coproc FENCE { sleep 0.02; exit 1; }",
      "fence_pid=\"$FENCE_PID\"",
      "exec {fence_output_fd}<&\"${FENCE[0]}\"",
      "exec {fence_input_fd}>&\"${FENCE[1]}\"",
      "read_status=0",
      "IFS= read -r -t 2 -u \"$fence_output_fd\" fence_line || read_status=$?",
      "if (( read_status != 1 )); then printf 'expected fence EOF, got status %s\\n' \"$read_status\" >&2; exit 90; fi",
      "if (( read_status == 1 )); then (printf 'abort\\n' >&\"$fence_input_fd\") 2>/dev/null || true; fi",
      "exec {fence_input_fd}>&-",
      "exec {fence_output_fd}<&-",
      "wait \"$fence_pid\" || true",
      "printf 'survived\\n'",
    ].join("\n");
    const result = spawnSync("bash", ["-c", script], { encoding: "utf8", timeout: 5_000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("survived");
  });

  it.skipIf(!bashAvailable)("serves the exact candidate when canonical main remains unchanged", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      DEPLOY_SHA: fixture.candidateSha,
    });

    expect(result.status).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("reverse_proxy bodycast-app-prod:3000");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const stagePath = stagedCandidatePath(fixture);
    assertStageOutsideLiveRoutes(fixture.routes, stagePath);
    expect(events).toContain(`watch-ignored-outside-live-routes:${path.posix.basename(stagePath)}`);
    assertNoWatcherServingBeforeAtomicPublish(events);
    expect(events.filter((event) => event === "caddy-active-config:serving")).toHaveLength(1);
    expect(events.indexOf("atomic-live-route-replacement:bodycast.caddy"))
      .toBeLessThan(events.indexOf("caddy-reload:serving"));
    expect(events.indexOf("caddy-reload:serving"))
      .toBeLessThan(events.indexOf("caddy-active-config:serving"));
    expect(events.indexOf("live-route-before-validate:maintenance")).toBeLessThan(events.indexOf("canonical-main-fetch"));
    expect(events.indexOf("canonical-main-fetch")).toBeLessThan(events.indexOf("live-route-mutation:serving"));
    expect(events.indexOf("live-route-mutation:serving")).toBeLessThan(events.indexOf("caddy-reload:serving"));
  }, 30_000);

  it.skipIf(!bashAvailable)("restores maintenance and fails if serving reload fails", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    writeFileSync(path.join(fixture.root, "app-sha"), fixture.candidateSha + "\n");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      DEPLOY_SHA: fixture.candidateSha,
      FAIL_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("X-BodyCast-Deploy-Maintenance");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(result.stderr).toContain("Serving-route verification failed; maintenance marker is retained for safe recovery.");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("caddy-reload-failed:serving");
    expect(events).toContain("caddy-reload:maintenance");
    expect(events).toContain("public-probe:503:https://bodycast.example.test/");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 0 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("serves Training only after exact V3 marker, immutable image, and held V4 fence", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
    });

    expect(result.status).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("reverse_proxy bodycast-app-prod:3000");
    expect(existsSync(markerPath)).toBe(false);
    expect(existsSync(path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release"))).toBe(false);
    expect(existsSync(path.join(fixture.root, "image-rollback"))).toBe(false);
    expect(readdirSync(fixture.routes).some((name) => name.startsWith(".bodycast-maintenance-backup."))).toBe(false);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const currentWait = events.indexOf("training-refresh-current-wait");
    const fenceStart = events.indexOf("unified-v4-fence-start");
    const fenceReady = events.indexOf("unified-v4-fence-ready");
    const finalMainFetch = events.lastIndexOf("canonical-main-fetch");
    const finalMaintenanceProbe = events.lastIndexOf("public-probe:503:https://bodycast.example.test/");
    const routeCommit = events.indexOf("live-route-mutation:serving");
    const reload = events.indexOf("caddy-reload:serving");
    const healthProbe = events.indexOf("public-probe:200:https://bodycast.example.test/api/health");
    const fenceCommit = events.indexOf("unified-v4-fence-committed");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(currentWait).toBeGreaterThanOrEqual(0);
    expect(currentWait).toBeLessThan(fenceStart);
    expect(dockerLog).toContain(`BODYCAST_EXPECTED_PRISMA_DB_IDENTITY=${PRODUCTION_DB_ENDPOINT_IDENTITY}`);
    expect(events).not.toContain("training-refresh-current-identity-missing");
    expect(fenceReady).toBeGreaterThanOrEqual(0);
    expect(fenceReady).toBeLessThan(finalMainFetch);
    expect(finalMainFetch).toBeLessThan(routeCommit);
    expect(finalMainFetch).toBeLessThan(finalMaintenanceProbe);
    expect(finalMaintenanceProbe).toBeLessThan(routeCommit);
    expect(routeCommit).toBeLessThan(reload);
    expect(reload).toBeLessThan(healthProbe);
    expect(healthProbe).toBeLessThan(fenceCommit);
    expect(events).not.toContain("public-probe:200:https://bodycast.example.test/api/readiness");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("migration-context-pin");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps schema-ready Training traffic in maintenance when refresh currentness does not converge", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_TRAINING_REFRESH_CURRENT_WAIT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Training refresh and Unified V4 did not converge; traffic remains in maintenance.");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("training-refresh-current-timeout");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("live-route-mutation:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("serves the exact Training session-context V3 app-ready release under the existing fence", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    writeFileSync(markerPath, [
      "schemaVersion=3",
      "manifestId=training-session-context-v1",
      `migrationOriginSha=${trainingReleaseSha}`,
      `deploySha=${trainingReleaseSha}`,
      "state=app-ready",
      "workflowRunId=40123456792",
      "workflowRunAttempt=1",
      "authorizationId=training-context-authorization",
      `lineageDigest=${"d".repeat(64)}`,
      "spawnState=started",
      `sourceMarkerDigest=${"e".repeat(64)}`,
      `compatibilityDigest=${"f".repeat(64)}`,
      "",
    ].join("\n"));
    const parsedMarker = runFixture(fixture,
      'source scripts/production-release-marker.sh; read_bodycast_release_marker; printf "%s|%s|%s|%s|%s\\n" "$BODYCAST_MARKER_SCHEMA_VERSION" "$BODYCAST_MARKER_MANIFEST_ID" "$BODYCAST_MARKER_STATE" "$BODYCAST_MARKER_DEPLOY_SHA" "$BODYCAST_DEPLOY_SHA"',
      { BODYCAST_DEPLOY_SHA: trainingReleaseSha });
    expect(parsedMarker.status, parsedMarker.stderr).toBe(0);
    expect(parsedMarker.stdout.trim()).toBe(`3|training-session-context-v1|app-ready|${trainingReleaseSha}|${trainingReleaseSha}`);
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("reverse_proxy bodycast-app-prod:3000");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("unified-v4-fence-ready");
    expect(existsSync(markerPath)).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("serves a migration-free Training candidate only after schema, raw identity, and held currentness gates", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    rmSync(markerPath, { force: true });
    const expectedDatabaseIdentity = PRODUCTION_DB_IDENTITY;
    const expectedRawFingerprint = "e".repeat(64);
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_EXPECTED_DB_IDENTITY: expectedDatabaseIdentity,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: expectedRawFingerprint,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
    });
    expect(result.status).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events).toContain("unified-v4-raw-fingerprint-assertion");
    expect(events).toContain("unified-v4-fence-committed");
    expect(events).toContain("schema-preflight-no-deps");
    const refreshWait = events.indexOf("training-refresh-current");
    const fenceReady = events.indexOf("unified-v4-fence-ready");
    const schemaPreflight = events.lastIndexOf("schema-preflight-no-deps");
    const prismaIdentityChecks = events.flatMap((event, index) => event === "prisma-db-identity" ? [index] : []);
    const routeCommit = events.indexOf("live-route-mutation:serving");
    const fenceCommit = events.indexOf("unified-v4-fence-committed");
    expect(schemaPreflight).toBeGreaterThanOrEqual(0);
    expect(prismaIdentityChecks.length).toBeGreaterThanOrEqual(2);
    expect(prismaIdentityChecks.at(-1)).toBeGreaterThan(schemaPreflight);
    expect(prismaIdentityChecks.at(-1)).toBeLessThan(refreshWait);
    expect(refreshWait).toBeGreaterThan(schemaPreflight);
    expect(events).not.toContain("training-refresh-generations-current");
    expect(refreshWait).toBeLessThan(fenceReady);
    expect(fenceReady).toBeGreaterThan(schemaPreflight);
    expect(fenceReady).toBeLessThan(routeCommit);
    expect(routeCommit).toBeLessThan(fenceCommit);
    expect(events).toContain("public-probe:200:https://bodycast.example.test/api/readiness");
    expect(existsSync(markerPath)).toBe(false);
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("prisma migrate deploy");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("--assert-prisma-database-identity");
    expect(dockerLog).toContain('-e BODYCAST_EXPECTED_PRISMA_DB_IDENTITY=bodycast|16384|7419276301947620311|bodycast|17.5|172.20.0.2|5432');
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps migration-free serving blocked on stale Training/Unified state without replay or route change", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    rmSync(markerPath, { force: true });
    const beforeRoute = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      FAIL_TRAINING_REFRESH_CURRENT_WAIT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Training or Unified V4 currentness is stale; traffic remains in maintenance.");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(beforeRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("training-refresh-current-timeout");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("live-route-mutation:serving");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("--wait-training-refresh-current");
    expect(dockerLog).not.toContain("--owner-authorized-active-energy-convergence");
  }, 30_000);

  it.skipIf(!bashAvailable)("serves the exact app-ready Auth release on 77/77 schema through the same raw-integrity and held-currentness gates", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    for (const migration of ["20261025000000_auth_test_001", "20261025000001_auth_test_002", "20261025000002_auth_test_003"]) {
      const migrationFile = path.join(fixture.repo, "prisma", "migrations", migration, "migration.sql");
      mkdirSync(path.dirname(migrationFile), { recursive: true });
      writeFileSync(migrationFile, `-- ${migration}\n`);
    }
    writeFileSync(markerPath, [
      "schemaVersion=3",
      "manifestId=auth-multiuser-v1",
      "migrationOriginSha=18e67d53856af1f4742bbe9626abbd005b70e8bf",
      `deploySha=${trainingReleaseSha}`,
      "state=app-ready",
      "workflowRunId=40123456790",
      "workflowRunAttempt=1",
      "authorizationId=auth-migration-authorization-01",
      `lineageDigest=${"b".repeat(64)}`,
      "spawnState=started",
      `sourceMarkerDigest=${"c".repeat(64)}`,
      `compatibilityDigest=${"d".repeat(64)}`,
      "",
    ].join("\n"));

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
    });

    expect(result.status).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(existsSync(markerPath)).toBe(true);
    const retainedMarker = readFileSync(markerPath, "utf8");
    expect(retainedMarker).toContain(`deploySha=${trainingReleaseSha}`);
    expect(retainedMarker).toContain("state=app-ready");
    expect(result.stdout).toContain("Auth schema handoff retained at app-ready");
    expect(result.stdout).toContain("Exact Auth app-ready SHA is serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events).toContain("unified-v4-raw-fingerprint-assertion");
    expect(events).toContain("training-refresh-current");
    expect(events).toContain("unified-v4-fence-committed");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/login");
    expect(events).toContain("public-probe:401:https://bodycast.example.test/api/v1/days?limit=1");
    expect(result.stdout).toContain("BODYCAST_AUTH_HISTORY_ANONYMOUS=unauthorized");
    expect(events.indexOf("training-refresh-current")).toBeLessThan(events.indexOf("live-route-mutation:serving"));
    expect(events.indexOf("live-route-mutation:serving")).toBeLessThan(events.indexOf("unified-v4-fence-committed"));
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toMatch(/prisma\s+migrate\s+deploy|prisma\s+migrate\s+reset/);
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps Auth migration-free traffic in maintenance if anonymous history access is exposed", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    for (const migration of ["20261025000000_auth_test_001", "20261025000001_auth_test_002", "20261025000002_auth_test_003"]) {
      const migrationFile = path.join(fixture.repo, "prisma", "migrations", migration, "migration.sql");
      mkdirSync(path.dirname(migrationFile), { recursive: true });
      writeFileSync(migrationFile, `-- ${migration}\n`);
    }
    writeFileSync(markerPath, [
      "schemaVersion=3",
      "manifestId=auth-multiuser-v1",
      "migrationOriginSha=18e67d53856af1f4742bbe9626abbd005b70e8bf",
      `deploySha=${trainingReleaseSha}`,
      "state=app-ready",
      "workflowRunId=40123456790",
      "workflowRunAttempt=1",
      "authorizationId=auth-migration-authorization-01",
      `lineageDigest=${"b".repeat(64)}`,
      "spawnState=started",
      `sourceMarkerDigest=${"c".repeat(64)}`,
      `compatibilityDigest=${"d".repeat(64)}`,
      "",
    ].join("\n"));
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      PRODUCTION_MIGRATION_LEDGER_STATE: "77|0",
      AUTH_PRIVATE_API_UNEXPECTED_200: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(result.stderr).toContain("Auth candidate did not keep anonymous Training history access protected.");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("unified-v4-fence-aborted");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps Auth serving in maintenance when the app-ready marker belongs to another schema manifest", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(result.stderr).toContain("Auth migration-free serving requires the Auth V3 handoff marker.");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("live-route-mutation:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("serves a compatible exact-SHA Training session-context handoff through migration-free currentness checks", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    writeFileSync(markerPath, [
      "schemaVersion=3",
      "manifestId=training-session-context-v1",
      `migrationOriginSha=${trainingReleaseSha}`,
      `deploySha=${trainingReleaseSha}`,
      "state=app-ready",
      "workflowRunId=40123456792",
      "workflowRunAttempt=1",
      "authorizationId=training-context-authorization",
      `lineageDigest=${"d".repeat(64)}`,
      "spawnState=started",
      `sourceMarkerDigest=${"e".repeat(64)}`,
      `compatibilityDigest=${"f".repeat(64)}`,
      "",
    ].join("\n"));
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_MIGRATION_FREE_MARKER_MODE: "training",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      PRODUCTION_MIGRATION_LEDGER_STATE: "79|0",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(existsSync(markerPath)).toBe(false);
    expect(readdirSync(path.dirname(fixture.routes)).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(0);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("unified-v4-fence-ready");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/login");
    expect(events).toContain("public-probe:401:https://bodycast.example.test/api/v1/days?limit=1");
    expect(events).toContain("live-route-mutation:serving");
    expect(result.stdout).toContain("BODYCAST_AUTH_HISTORY_ANONYMOUS=unauthorized");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("prisma migrate deploy");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps migration-free serving closed for an unsupported Training marker", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_MIGRATION_FREE_MARKER_MODE: "training",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      PRODUCTION_MIGRATION_LEDGER_STATE: "79|0",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(result.stderr).toContain("Training migration-free serving requires a Training V3 handoff marker.");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("live-route-mutation:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps migration-free serving in maintenance when the currentness fence rejects", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    rmSync(markerPath, { force: true });
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      FAIL_TRAINING_V4_CHECK: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("unified-v4-fence-rejected");
    expect(events).not.toContain("live-route-mutation:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("restores and confirms migration-free maintenance when exact serving-route verification fails after fence commit", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    rmSync(markerPath, { force: true });
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      CORRUPT_ROUTE_AFTER_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(existsSync(markerPath)).toBe(false);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("unified-v4-fence-committed");
    expect(events).toContain("route-corrupted-after-serving-reload");
    expect(events).toContain("caddy-active-config:maintenance");
    expect(events).toContain("public-probe:503:https://bodycast.example.test/");
    expect(result.stderr).toContain("Maintenance is confirmed after the post-fence route verification failure");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 0 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable).each([
    ["readiness", { FAIL_CANDIDATE_READINESS_PROBE: "1" }],
  ])("restores migration-free maintenance when the public readiness probe fails under the held fence", (_name, failureEnv) => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    rmSync(markerPath, { force: true });
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
      BODYCAST_EXPECTED_DB_IDENTITY: PRODUCTION_DB_IDENTITY,
      BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT: "e".repeat(64),
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE: AUDIT_RETENTION_BASELINE,
      BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS: AUDIT_PRUNE_EVENTS,
      ...failureEnv,
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("caddy-active-config:maintenance");
    expect(events).toContain("unified-v4-fence-aborted");
    expect(events).not.toContain("unified-v4-fence-committed");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 0 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("does not publish the route when the final maintenance 503 probe fails", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_THIRD_MAINTENANCE_PROBE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Public maintenance probe did not return the exact uncached per-attempt 503 response.");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(existsSync(markerPath)).toBe(true);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("public-probe:502:https://bodycast.example.test/");
    expect(events).not.toContain("live-route-mutation:serving");
    expect(events).not.toContain("caddy-reload:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("serially reconciles an ambiguous Training reload before confirming maintenance", async () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      AMBIGUOUS_SERVING_RELOAD: "1",
      AMBIGUOUS_RELOAD_DELAY_MS: "1500",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Ambiguous Caddy reload reconciled");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(fixture.routes).filter((name) => name.startsWith(".bodycast-maintenance-backup."))).toHaveLength(0);
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "app-restart"), "utf8").trim()).toBe("always");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events).toContain("caddy-reload-timeout:serving");
    expect(events).toContain("late-caddy-serving-config");
    expect(events).toContain("caddy-maintenance-waits-for-prior-load");
    expect(events.filter((event) => event === "public-probe:503:https://bodycast.example.test/")).toHaveLength(4);
    const lateApply = events.indexOf("late-caddy-serving-config");
    const reloadTimeout = events.indexOf("caddy-reload-timeout:serving");
    const maintenanceReload = events.lastIndexOf("caddy-reload:maintenance");
    const maintenanceWait = events.lastIndexOf("caddy-maintenance-waits-for-prior-load");
    const maintenanceApply = events.lastIndexOf("caddy-active-config:maintenance");
    const confirmedPublic503 = events.lastIndexOf("public-probe:503:https://bodycast.example.test/");
    expect(reloadTimeout).toBeLessThan(lateApply);
    expect(maintenanceReload).toBeLessThan(maintenanceWait);
    expect(maintenanceWait).toBeLessThan(lateApply);
    expect(lateApply).toBeLessThan(maintenanceApply);
    expect(maintenanceApply).toBeLessThan(confirmedPublic503);
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("update --restart=no bodycast-app-prod");
    expect(dockerLog).not.toContain("stop --time 5 bodycast-app-prod");

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the Training candidate running when maintenance reload remains UNKNOWN", async () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      AMBIGUOUS_SERVING_RELOAD: "1",
      AMBIGUOUS_RELOAD_DELAY_MS: "250",
      FAIL_MAINTENANCE_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Caddy state remains UNKNOWN");
    expect(result.stderr).toContain("Maintenance is not confirmed");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(fixture.routes).filter((name) => name.startsWith(".bodycast-maintenance-backup."))).toHaveLength(1);
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("update --restart=no bodycast-app-prod");
    expect(dockerLog).not.toContain("stop --time 5 bodycast-app-prod");

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "app-restart"), "utf8").trim()).toBe("always");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps Training recovery evidence when public maintenance cannot be confirmed", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      AMBIGUOUS_SERVING_RELOAD: "1",
      AMBIGUOUS_RELOAD_DELAY_MS: "100",
      FAIL_FOURTH_MAINTENANCE_PROBE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Caddy state remains UNKNOWN");
    expect(result.stderr).toContain("Maintenance is not confirmed");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(fixture.routes).filter((name) => name.startsWith(".bodycast-maintenance-backup."))).toHaveLength(1);
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("caddy-active-config:maintenance");
    expect(events).toContain("public-probe:502:https://bodycast.example.test/");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("update --restart=no bodycast-app-prod");
    expect(dockerLog).not.toContain("stop --time 5 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("reconciles a failed Training serving reload before the V4 fence commits", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(fixture.routes).filter((name) => name.startsWith(".bodycast-maintenance-backup."))).toHaveLength(0);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("caddy-reload-failed:serving");
    expect(events).toContain("caddy-active-config:maintenance");
    expect(events).toContain("public-probe:503:https://bodycast.example.test/");
    expect(events).toContain("unified-v4-fence-aborted");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("update --restart=no bodycast-app-prod");
    expect(dockerLog).not.toContain("stop --time 5 bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the serving route terminal after the Training V4 fence commits", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      CORRUPT_ROUTE_AFTER_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Training serving was committed by the PostgreSQL fence");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("fixture route changed");
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(fixture.routes).filter((name) => name.startsWith(".bodycast-maintenance-backup."))).toHaveLength(1);
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const fenceCommit = events.indexOf("unified-v4-fence-committed");
    expect(fenceCommit).toBeGreaterThanOrEqual(0);
    expect(events.slice(fenceCommit + 1)).not.toContain("caddy-reload:maintenance");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 5 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps maintenance when the V4 fence exits after READY and before route publication", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_TRAINING_FENCE_AFTER_READY: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("live-route-mutation:serving");
    expect(existsSync(markerPath)).toBe(true);
  }, 30_000);

  it.skipIf(!bashAvailable)("restores maintenance and retains marker when the Training V4 fence fails after route health", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_TRAINING_FENCE_COMMIT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(existsSync(markerPath)).toBe(true);
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("unified-v4-fence-commit-failed");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("public-probe:503:https://bodycast.example.test/");
    expect(existsSync(path.join(fixture.repo, ".git", "bodycast-production-pre-ddl-release"))).toBe(true);
    expect(existsSync(path.join(fixture.root, "image-rollback"))).toBe(true);
    expect(readdirSync(fixture.routes).some((name) => name.startsWith(".bodycast-maintenance-backup."))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps maintenance active when Training V4 currentness is stale", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_TRAINING_V4_CHECK: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("unified-v4-fence-rejected");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("caddy reload");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects main movement after Training currentness and before route publication", () => {
    const { fixture, trainingReleaseSha, advancedMainSha } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      ADVANCE_SHA: advancedMainSha,
      ADVANCE_ON_MAIN_FETCH_NUMBER: "2",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Refusing stale release SHA");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("unified-v4-fence-ready");
    expect(events).toContain("main-advanced");
    expect(events).not.toContain("live-route-mutation:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("restores maintenance if Training route health fails under the V4 fence", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_CANDIDATE_PUBLIC_PROBE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("unified-v4-fence-ready");
    expect(events).toContain("caddy-reload:maintenance");
    expect(events).toContain("unified-v4-fence-aborted");
  }, 30_000);

  it.skipIf(!bashAvailable)("fails closed instead of markerless V4 serving for a Training release tree", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    const migrationPath = "prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql";
    const absoluteMigrationPath = path.join(fixture.repo, migrationPath);
    mkdirSync(path.dirname(absoluteMigrationPath), { recursive: true });
    writeFileSync(absoluteMigrationPath, "-- Training release identity fixture\n");
    execFileSync(fixture.realGit, ["-C", fixture.repo, "add", migrationPath]);
    execFileSync(fixture.realGit, ["-C", fixture.repo, "commit", "-m", "fixture Training release"], { stdio: "ignore" });
    const trainingReleaseSha = execFileSync(fixture.realGit, ["-C", fixture.repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync(fixture.realGit, ["-C", fixture.repo, "push", "origin", `${trainingReleaseSha}:refs/heads/main`], { stdio: "ignore" });

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("The exact-SHA app-ready marker is required for this rollout step.");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("canonical-main-fetch");
    expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("fails closed when the exact release commit is unavailable", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    const unknownSha = "f".repeat(40);
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: unknownSha,
      DEPLOY_SHA: unknownSha,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("exact release tree is unavailable; migration lineage cannot be classified");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("lock-acquired");
    expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("blocks a Training V2 v4-ready marker instead of routing it through legacy serving", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    const migrationPath = "prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql";
    const absoluteMigrationPath = path.join(fixture.repo, migrationPath);
    mkdirSync(path.dirname(absoluteMigrationPath), { recursive: true });
    writeFileSync(absoluteMigrationPath, "-- Training release identity fixture\n");
    execFileSync(fixture.realGit, ["-C", fixture.repo, "add", migrationPath]);
    execFileSync(fixture.realGit, ["-C", fixture.repo, "commit", "-m", "fixture Training release"], { stdio: "ignore" });
    const trainingReleaseSha = execFileSync(fixture.realGit, ["-C", fixture.repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync(fixture.realGit, ["-C", fixture.repo, "push", "origin", `${trainingReleaseSha}:refs/heads/main`], { stdio: "ignore" });
    writeFileSync(path.join(fixture.repo, ".git", "bodycast-production-schema-cutover"), [
      "schemaVersion=2",
      "manifestId=training-mutation-ledger-refresh-queue-v1",
      `releaseSha=${trainingReleaseSha}`,
      "state=v4-ready",
      "workflowRunId=21",
      "workflowRunAttempt=1",
      "authorizationId=training-migration-authorization-01",
      `lineageDigest=${"a".repeat(64)}`,
      "spawnState=started",
      "",
    ].join("\n"));

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("The exact-SHA app-ready marker is required for this rollout step.");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("canonical-main-fetch");
    expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
  }, 30_000);

  it.skipIf(!bashAvailable)("restores maintenance if auto-watch serves candidate before a failed reload", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    writeFileSync(path.join(fixture.root, "app-sha"), fixture.candidateSha + "\n");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      DEPLOY_SHA: fixture.candidateSha,
      CADDY_AUTO_WATCH: "1",
      FAIL_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("X-BodyCast-Deploy-Maintenance");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("auto-watch-serving-effect");
    expect(events).toContain("caddy-reload-failed:serving");
    expect(events).toContain("caddy-reload:maintenance");
    expect(events).toContain("public-probe:503:https://bodycast.example.test/");
    expect(result.stderr).toContain("Serving-route verification failed; maintenance marker is retained for safe recovery.");
  }, 30_000);

  it.skipIf(!bashAvailable)("fails the watcher-safety invariant if candidate staging moves under the live routes directory", () => {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);

    const primitivesPath = path.join(fixture.repo, "scripts", "production-route-primitives.sh");
    const primitives = readFileSync(primitivesPath, "utf8");
    const safeStage = 'temporary="$(mktemp "${route_parent}/.bodycast-route-stage.XXXXXX")"';
    const unsafeStage = 'temporary="$(mktemp "${CADDY_ROUTES_PATH}/.bodycast-route-stage.XXXXXX")"';
    expect(primitives).toContain(safeStage);
    const servingStageAt = primitives.indexOf("bodycast_stage_serving_route_config() {");
    const beforeServingStage = primitives.slice(0, servingStageAt);
    const servingStage = primitives.slice(servingStageAt);
    expect(servingStage).toContain(safeStage);
    writeFileSync(primitivesPath, beforeServingStage + servingStage.replace(safeStage, unsafeStage));

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: fixture.candidateSha,
      DEPLOY_SHA: fixture.candidateSha,
      ADVANCE_ON_VALIDATE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events.some((event) => event.startsWith("watch-live-file-created:.bodycast-route-stage."))).toBe(true);
    expect(events.some((event) => event.startsWith("watch-live-file-change:.bodycast-route-stage."))).toBe(true);
    expect(events.some((event) => event.startsWith("watch-serving-effect:.bodycast-route-stage."))).toBe(true);
    expect(events).not.toContain("atomic-live-route-replacement:bodycast.caddy");
    expect(() => assertNoWatcherServingBeforeAtomicPublish(events))
      .toThrow("Caddy watcher served staged candidate bytes before atomic live-route replacement.");
  }, 30_000);

  it.skipIf(!bashAvailable)("does not publish a serving route when its staged file or parent cannot be synced", () => {
    const syncFailures = [
      'sync() { if [[ "$1" == "-f" && "$2" == *".bodycast-route-stage."* ]]; then return 67; fi; command sync "$@"; }; export -f sync;',
      'sync() { if [[ "$1" == "-f" && -d "$2" ]]; then return 68; fi; command sync "$@"; }; export -f sync;',
    ];

    for (const syncFailure of syncFailures) {
      const fixture = createFixture();
      writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
      const result = runFixture(fixture,
        `${syncFailure} source scripts/production-route-primitives.sh; bodycast_stage_serving_route_config bodycast-app-candidate`);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Could not durably stage the serving route before publication.");
      expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(maintenanceRoute());
      expect(readdirSync(path.dirname(fixture.routes)).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);
      expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("caddy-reload");
    }
  }, 30_000);
});
