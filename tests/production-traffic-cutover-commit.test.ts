import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bashAvailable, maintenanceRoute, createFixture, runFixture, runFixtureAsync, stagedCandidatePath, assertStageOutsideLiveRoutes, assertNoWatcherServingBeforeAtomicPublish, CANDIDATE_CONTAINER_ID, CANDIDATE_IMAGE_ID, PREVIOUS_CONTAINER_ID, PREVIOUS_IMAGE_ID, PREVIOUS_SHA, PRODUCTION_DB_ENDPOINT_IDENTITY, PRODUCTION_DB_IDENTITY, servingRoute } from "./helpers/production-release-cutover-fixture";

function prepareTrainingServeFixture(options: { includeTrainingMigration?: boolean } = {}) {
  const fixture = createFixture();
  execFileSync(fixture.realGit, ["-C", fixture.repo, "config", "core.autocrlf", "false"]);
  const migrationPath = "prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql";
  const absoluteMigrationPath = path.join(fixture.repo, migrationPath);
  execFileSync(fixture.realGit, ["-C", fixture.repo, "checkout", "-B", "main", fixture.candidateSha], { stdio: "ignore" });
  if (options.includeTrainingMigration !== false) {
    mkdirSync(path.dirname(absoluteMigrationPath), { recursive: true });
    writeFileSync(absoluteMigrationPath, "-- Training release identity fixture\n");
  }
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

function prepareBlueGreenServingFixture(options: { includeTrainingMigration?: boolean } = {}) {
  const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture(options);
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
  writeFileSync(path.join(fixture.root, "candidate-app-role"), "web\n");
  writeFileSync(path.join(fixture.root, "candidate-app-workers-disabled"), "1\n");
  writeFileSync(path.join(fixture.root, "app-role"), "owner\n");
  writeFileSync(path.join(fixture.root, "app-workers-disabled"), "0\n");
  writeFileSync(path.join(fixture.root, "worker-present"), "false\n");
  writeFileSync(path.join(fixture.root, "image-latest"), `${PREVIOUS_IMAGE_ID}\n`);
  fixture.env.CANDIDATE_SHA = trainingReleaseSha;
  fixture.env.ADVANCE_SHA = trainingReleaseSha;
  fixture.env.PREVIOUS_APP_RELEASE_SHA = previousAppSha;
  fixture.candidateSha = trainingReleaseSha;
  fixture.env.CANDIDATE_CONTAINER_ID = CANDIDATE_CONTAINER_ID;
  return fixture;
}

function prepareReverseBlueGreenServingFixture() {
  const fixture = prepareBlueGreenServingFixture();
  writeFileSync(path.join(fixture.routes, "bodycast.caddy"), servingRoute("bodycast-app-candidate"));
  writeFileSync(path.join(fixture.root, "active-route"), "serving\n");
  writeFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "bodycast-app-candidate\n");

  writeFileSync(path.join(fixture.root, "app-present"), "true\n");
  writeFileSync(path.join(fixture.root, "app-sha"), `${fixture.candidateSha}\n`);
  writeFileSync(path.join(fixture.root, "app-image-id"), `${CANDIDATE_IMAGE_ID}\n`);
  writeFileSync(path.join(fixture.root, "app-container-id"), `${PREVIOUS_CONTAINER_ID}\n`);
  writeFileSync(path.join(fixture.root, "app-status"), "healthy\n");
  writeFileSync(path.join(fixture.root, "app-role"), "web\n");
  writeFileSync(path.join(fixture.root, "app-workers-disabled"), "1\n");

  writeFileSync(path.join(fixture.root, "candidate-app-present"), "true\n");
  writeFileSync(path.join(fixture.root, "candidate-app-sha"), `${fixture.env.PREVIOUS_APP_RELEASE_SHA}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-image-id"), `${PREVIOUS_IMAGE_ID}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-container-id"), `${CANDIDATE_CONTAINER_ID}\n`);
  writeFileSync(path.join(fixture.root, "candidate-app-status"), "healthy\n");
  writeFileSync(path.join(fixture.root, "candidate-app-role"), "web\n");
  writeFileSync(path.join(fixture.root, "candidate-app-workers-disabled"), "1\n");

  writeFileSync(path.join(fixture.root, "image-latest"), `${CANDIDATE_IMAGE_ID}\n`);
  writeFileSync(path.join(fixture.root, "worker-present"), "true\n");
  writeFileSync(path.join(fixture.root, "worker-image-id"), `${PREVIOUS_IMAGE_ID}\n`);
  writeFileSync(path.join(fixture.root, "worker-sha"), `${fixture.env.PREVIOUS_APP_RELEASE_SHA}\n`);
  writeFileSync(path.join(fixture.root, "worker-status"), "healthy\n");
  writeFileSync(path.join(fixture.root, "worker-restart"), "unless-stopped\n");
  writeFileSync(path.join(fixture.root, "worker-role"), "owner\n");
  writeFileSync(path.join(fixture.root, "worker-workers-disabled"), "0\n");

  fixture.env.BODYCAST_PREVIOUS_APP_UPSTREAM = "bodycast-app-candidate";
  fixture.env.BODYCAST_CANDIDATE_APP_UPSTREAM = "bodycast-app-prod";
  fixture.env.BODYCAST_PREVIOUS_SLOT_IMAGE = "bodycast-app-candidate:latest";
  fixture.env.BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID = CANDIDATE_CONTAINER_ID;
  return fixture;
}

function writeV3AppReadyMarker(fixture: ReturnType<typeof createFixture>, manifestId: string): string {
  const markerPath = path.join(fixture.repo, ".git", "bodycast-production-release-marker", "marker");
  mkdirSync(path.dirname(markerPath), { recursive: true });
  writeFileSync(markerPath, [
    "schemaVersion=3",
    `manifestId=${manifestId}`,
    `migrationOriginSha=${fixture.candidateSha}`,
    `deploySha=${fixture.candidateSha}`,
    "state=app-ready",
    "workflowRunId=40123456792",
    "workflowRunAttempt=1",
    `authorizationId=${manifestId}-authorization`,
    `lineageDigest=${"d".repeat(64)}`,
    "spawnState=started",
    `sourceMarkerDigest=${"e".repeat(64)}`,
    `compatibilityDigest=${"f".repeat(64)}`,
    "",
  ].join("\n"));
  return markerPath;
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
    BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID: fixture.env.BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID ?? PREVIOUS_CONTAINER_ID,
    BODYCAST_PREVIOUS_SLOT_IMAGE: fixture.env.BODYCAST_PREVIOUS_SLOT_IMAGE ?? "bodycast-app:latest",
    BODYCAST_PREVIOUS_APP_UPSTREAM: fixture.env.BODYCAST_PREVIOUS_APP_UPSTREAM ?? "bodycast-app-prod",
    BODYCAST_CANDIDATE_APP_UPSTREAM: fixture.env.BODYCAST_CANDIDATE_APP_UPSTREAM ?? "bodycast-app-candidate",
    ...overrides,
  };
}

async function interruptCommittedHandoffCleanup(fixture: ReturnType<typeof createFixture>) {
  const signalPoint = path.join(fixture.root, "events.log.worker-handoff-signal");
  const script = [
    "rm() {",
    "  if [[ \"$*\" == *\".bodycast-route-stage.\"* && \"$(cat \"$WORKER_PRESENT_FILE\" 2>/dev/null || true)\" == \"true\" && ! -e \"$EVENT_LOG.worker-handoff-signal\" ]]; then",
    "    : > \"$EVENT_LOG.worker-handoff-signal\"",
    "    kill -TERM \"$$\"",
    "  fi",
    "  if [[ \"$*\" == *\".bodycast-route-stage.\"* && \"${FAIL_BLUE_GREEN_ROUTE_STAGE_CLEANUP:-0}\" == \"1\" ]]; then",
    "    printf '%s\\n' \"worker-handoff-stage-cleanup-failed\" >> \"$EVENT_LOG\"",
    "    return 1",
    "  fi",
    "  command rm \"$@\"",
    "}",
    "export -f rm",
    "bash scripts/production-traffic-cutover.sh migration-free-serving",
  ].join("\n");
  const result = await runFixtureAsync(fixture, script, blueGreenServeOverrides(fixture, {
    FAIL_BLUE_GREEN_ROUTE_STAGE_CLEANUP: "1",
  }));
  return { result, signalPoint };
}

function expectOneWorkerOwnerAcrossTransitions(fixture: ReturnType<typeof createFixture>) {
  const counts = readFileSync(path.join(fixture.root, "events.log"), "utf8")
    .split(/\r?\n/)
    .filter((event) => event.startsWith("worker-owner-count:"))
    .map((event) => Number(event.slice("worker-owner-count:".length)));
  expect(counts.length).toBeGreaterThan(0);
  expect(counts.every((count) => count <= 1)).toBe(true);
  expect(counts[counts.length - 1]).toBe(1);
}

describe("serving-route commit boundary", () => {
  it.skipIf(!bashAvailable)("advances the exact handoff only after candidate health and restores the prior marker bytes on release failure", () => {
    const deploy = readFileSync(path.join(process.cwd(), "scripts", "deploy.sh"), "utf8");
    const cutover = readFileSync(path.join(process.cwd(), "scripts", "production-traffic-cutover.sh"), "utf8");
    const candidateCompose = readFileSync(path.join(process.cwd(), "docker-compose.candidate.prod.yml"), "utf8").replace(/\r\n/g, "\n");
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
      'BODYCAST_SCHEMA_CHANGE_BLUE_GREEN=0',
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

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout + result.stderr).toContain("Prior migration-free handoff marker SHA/state/digest was restored exactly.");
  }, 30_000);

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

  it.skipIf(!bashAvailable)("serves an app-only candidate without a historical Training migration file", () => {
    const fixture = prepareBlueGreenServingFixture({ includeTrainingMigration: false });
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8"))
      .not.toContain("--wait-training-refresh-current");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects migration-free serving without a Blue-Green candidate", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const routeBefore = readFileSync(routePath, "utf8");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      BODYCAST_MIGRATION_FREE_SERVE: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Migration-free serving requires the Blue-Green candidate path.");
    expect(readFileSync(routePath, "utf8")).toBe(routeBefore);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
  }, 30_000);

  it.skipIf(!bashAvailable)("switches to a healthy candidate while retaining the old app as a rollback target", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "candidate-app-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "app-role"), "utf8").trim()).toBe("web");
    expect(readFileSync(path.join(fixture.root, "worker-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "worker-role"), "utf8").trim()).toBe("owner");
    expect(readFileSync(path.join(fixture.root, "worker-image-id"), "utf8").trim()).toBe(CANDIDATE_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "worker-sha"), "utf8").trim()).toBe(fixture.candidateSha);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    const eventLines = events.trim().split(/\r?\n/);
    const routePublished = eventLines.indexOf("live-route-mutation:serving");
    const priorOwnerDemoted = eventLines.indexOf(`app-worker-role:${fixture.env.PREVIOUS_APP_RELEASE_SHA}:web`);
    const candidateOwnerStarted = eventLines.indexOf(`compose-up-worker:${fixture.candidateSha}:${CANDIDATE_IMAGE_ID}`);
    expect(routePublished).toBeGreaterThan(-1);
    expect(routePublished).toBeLessThan(priorOwnerDemoted);
    expect(priorOwnerDemoted).toBeLessThan(candidateOwnerStarted);
    expectOneWorkerOwnerAcrossTransitions(fixture);
    expect(events).not.toContain("training-refresh-current");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("unified-v4-fence-committed");
    expect(events).not.toContain("compose-stop-app");
    expect(events).not.toContain("compose-remove-app");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/login");
    expect(events).toContain("public-probe:401:https://bodycast.example.test/api/v1/days?limit=1");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("--assert-prisma-database-identity");
    expect(dockerLog).toContain("--no-build --force-recreate app");
    expect(dockerLog).toContain("--no-build --force-recreate app-worker");
  }, 30_000);

  it.skipIf(!bashAvailable)("retries a transient unhealthy worker until the exact candidate becomes healthy", () => {
    const fixture = prepareBlueGreenServingFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, {
        FIXTURE_WORKER_HEALTH_SEQUENCE: "unhealthy,unhealthy,healthy",
      }));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "worker-image-id"), "utf8").trim()).toBe(CANDIDATE_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "worker-sha"), "utf8").trim()).toBe(fixture.candidateSha);
    const healthSamples = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/)
      .filter((event) => event.startsWith("worker-health-sample:"));
    expect(healthSamples.slice(0, 3)).toEqual([
      "worker-health-sample:unhealthy",
      "worker-health-sample:unhealthy",
      "worker-health-sample:healthy",
    ]);
    expectOneWorkerOwnerAcrossTransitions(fixture);
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects a stopped or wrong-image worker instead of treating it as ready", () => {
    const cases = [
      ["stopped", { FIXTURE_WORKER_STATE_OVERRIDE: "exited" }],
      ["wrong-image", { FIXTURE_WORKER_IMAGE_ID_OVERRIDE: "sha256:" + "d".repeat(64) }],
    ] as const;

    for (const [name, overrides] of cases) {
      const fixture = prepareBlueGreenServingFixture();
      const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
        blueGreenServeOverrides(fixture, overrides));

      expect(result.status, `${name}: ${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(result.stderr, name).toContain("did not become ready within the bounded wait");
      expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim(), name).toBe("serving");
      expect(readFileSync(path.join(fixture.root, "app-role"), "utf8").trim(), name).toBe("owner");
      expect(readFileSync(path.join(fixture.root, "worker-status"), "utf8").trim(), name).toBe("exited");
      expectOneWorkerOwnerAcrossTransitions(fixture);
    }
  }, 60_000);

  it.skipIf(!bashAvailable)("restores the previous worker owner before restoring its route when candidate worker readiness fails", () => {
    const fixture = prepareBlueGreenServingFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { FAIL_CANDIDATE_WORKER_START: "1" }));

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "app-role"), "utf8").trim()).toBe("owner");
    expect(readFileSync(path.join(fixture.root, "worker-status"), "utf8").trim()).toBe("exited");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const candidateOwnerFailed = events.indexOf(`compose-up-worker-failed:${fixture.candidateSha}`);
    const failedOwnerStopped = events.indexOf("worker-stop-confirmed");
    const priorOwnerRestored = events.lastIndexOf(`app-worker-role:${fixture.env.PREVIOUS_APP_RELEASE_SHA}:owner`);
    const priorRouteRestored = events.lastIndexOf("live-route-mutation:serving");
    expect(candidateOwnerFailed).toBeGreaterThan(-1);
    expect(candidateOwnerFailed).toBeLessThan(failedOwnerStopped);
    expect(failedOwnerStopped).toBeLessThan(priorOwnerRestored);
    expect(priorOwnerRestored).toBeLessThan(priorRouteRestored);
    expectOneWorkerOwnerAcrossTransitions(fixture);
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects a candidate app whose worker-disable flag is not enabled", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routeBefore = readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8");
    writeFileSync(path.join(fixture.root, "candidate-app-workers-disabled"), "0\n");

    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture));

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(result.stderr).toContain("The candidate app must be worker-disabled web role.");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(routeBefore);
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toMatch(/compose up|caddy-reload|live-route-mutation/);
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

  it.skipIf(!bashAvailable)("restores the prior route when a markerless candidate exposes anonymous history", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { AUTH_CANDIDATE_PRIVATE_API_UNEXPECTED_200: "1" }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Auth candidate did not keep anonymous Training history access protected.");
    expect(result.stderr).toContain("Prior app route was restored and confirmed healthy after the candidate probe failed.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/api/v1/days?limit=1");
    expect(events.match(/caddy-reload:serving/g)).toHaveLength(2);
  }, 30_000);

  it.skipIf(!bashAvailable)("serves a compatible Training handoff on the Blue-Green app-only path", () => {
    const fixture = prepareBlueGreenServingFixture();
    const markerPath = writeV3AppReadyMarker(fixture, "training-session-context-v1");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { BODYCAST_MIGRATION_FREE_MARKER_MODE: "training" }));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(existsSync(markerPath)).toBe(false);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("training-refresh-current");
    expect(events).toContain("public-probe:200:https://bodycast.example.test/login");
    expect(events).toContain("public-probe:401:https://bodycast.example.test/api/v1/days?limit=1");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the prior route when an Auth handoff marker has the wrong manifest", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const routeBefore = readFileSync(routePath, "utf8");
    writeV3AppReadyMarker(fixture, "training-session-context-v1");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { BODYCAST_MIGRATION_FREE_MARKER_MODE: "auth" }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Auth migration-free serving requires the Auth V3 handoff marker.");
    expect(readFileSync(routePath, "utf8")).toBe(routeBefore);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("caddy reload");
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

  it.skipIf(!bashAvailable)("removes only exact unpublished production stages when disk, loaded route, and public health agree", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routeParent = path.dirname(fixture.routes);
    const stagedPaths = Array.from({ length: 4 }, (_, index) =>
      path.join(routeParent, `.bodycast-route-stage.unpublished-${index}`));
    for (const stagedPath of stagedPaths) writeFileSync(stagedPath, servingRoute("bodycast-app-prod"));

    const result = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    const eventsPath = path.join(fixture.root, "events.log");
    const events = existsSync(eventsPath) ? readFileSync(eventsPath, "utf8") : "";

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stderr).toContain("Removed 4 exact unpublished production route stage(s)");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(servingRoute("bodycast-app-prod"));
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(readdirSync(routeParent).some((name) => name.startsWith(".bodycast-route-stage."))).toBe(false);
    expect(events).not.toContain("caddy-reload:");
    expect(events).not.toMatch(/compose|live-route-mutation/);
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps an unpublished candidate stage when the live production route is healthy", () => {
    const fixture = prepareBlueGreenServingFixture();
    const routeParent = path.dirname(fixture.routes);
    const candidateStage = path.join(routeParent, ".bodycast-route-stage.unpublished-candidate");
    writeFileSync(candidateStage, servingRoute("bodycast-app-candidate"));

    const result = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    const eventsPath = path.join(fixture.root, "events.log");
    const events = existsSync(eventsPath) ? readFileSync(eventsPath, "utf8") : "";

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("not an exact unpublished production route");
    expect(existsSync(candidateStage)).toBe(true);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toBe(servingRoute("bodycast-app-prod"));
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(events).not.toContain("caddy-reload:");
    expect(events).not.toMatch(/compose|live-route-mutation/);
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

  it.skipIf(!bashAvailable)("leaves no stale Blue-Green route stage after a successful slot cutover", () => {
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

  it.skipIf(!bashAvailable)("rotates from the candidate slot back to production while transferring the worker sidecar", () => {
    const fixture = prepareReverseBlueGreenServingFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture));

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-prod:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "worker-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "worker-role"), "utf8").trim()).toBe("owner");
    expect(readFileSync(path.join(fixture.root, "worker-image-id"), "utf8").trim()).toBe(CANDIDATE_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "worker-sha"), "utf8").trim()).toBe(fixture.candidateSha);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const routePublished = events.indexOf("live-route-mutation:serving");
    const oldWorkerStopped = events.indexOf("worker-stop-confirmed");
    const candidateWorkerStarted = events.indexOf(`compose-up-worker:${fixture.candidateSha}:${CANDIDATE_IMAGE_ID}`);
    expect(routePublished).toBeGreaterThan(-1);
    expect(routePublished).toBeLessThan(oldWorkerStopped);
    expect(oldWorkerStopped).toBeLessThan(candidateWorkerStarted);
    expectOneWorkerOwnerAcrossTransitions(fixture);
  }, 30_000);

  it.skipIf(!bashAvailable)("restores the previous sidecar owner before its route when reverse rotation worker startup fails", () => {
    const fixture = prepareReverseBlueGreenServingFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh migration-free-serving",
      blueGreenServeOverrides(fixture, { FAIL_CANDIDATE_WORKER_START: "1" }));

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "worker-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "worker-status"), "utf8").trim()).toBe("healthy");
    expect(readFileSync(path.join(fixture.root, "worker-image-id"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "worker-sha"), "utf8").trim())
      .toBe(fixture.env.PREVIOUS_APP_RELEASE_SHA);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    const routePublished = events.indexOf("live-route-mutation:serving");
    const candidateOwnerFailed = events.indexOf(`compose-up-worker-failed:${fixture.candidateSha}`);
    const candidateOwnerStopped = events.lastIndexOf("worker-stop-confirmed");
    const priorOwnerRestored = events.indexOf(
      `compose-up-worker:${fixture.env.PREVIOUS_APP_RELEASE_SHA}:${PREVIOUS_IMAGE_ID}`,
    );
    const priorRouteRestored = events.lastIndexOf("live-route-mutation:serving");
    expect(routePublished).toBeGreaterThan(-1);
    expect(candidateOwnerFailed).toBeGreaterThan(routePublished);
    expect(candidateOwnerStopped).toBeGreaterThan(candidateOwnerFailed);
    expect(priorOwnerRestored).toBeGreaterThan(candidateOwnerStopped);
    expect(priorRouteRestored).toBeGreaterThan(priorOwnerRestored);
    expectOneWorkerOwnerAcrossTransitions(fixture);
  }, 30_000);

  it.skipIf(!bashAvailable)("does not let route reconciliation switch slots when interrupted worker rollback is unconfirmed", async () => {
    const fixture = prepareBlueGreenServingFixture();
    const interrupted = await runFixtureAsync(fixture, [
      "docker() {",
      "  if [[ \"$*\" == \"stop --time 10 bodycast-app-worker-prod\" && \"${FAIL_CANDIDATE_WORKER_STOP:-0}\" == \"1\" ]]; then",
      "    printf '%s\\n' candidate-worker-stop-unconfirmed >> \"$EVENT_LOG\"",
      "    return 1",
      "  fi",
      "  command docker \"$@\"",
      "  local status=$?",
      "  if [[ \"$*\" == *\"--profile worker up -d --no-deps --no-build --force-recreate app-worker\"* && ! -e \"$EVENT_LOG.worker-handoff-signal\" ]]; then",
      "    : > \"$EVENT_LOG.worker-handoff-signal\"",
      "    kill -TERM \"$BASHPID\"",
      "  fi",
      "  return \"$status\"",
      "}",
      "export -f docker",
      "bash scripts/production-traffic-cutover.sh migration-free-serving",
    ].join("\n"), blueGreenServeOverrides(fixture, { FAIL_CANDIDATE_WORKER_STOP: "1" }));
    const routeParent = path.dirname(fixture.routes);
    const unknownMarker = path.join(routeParent, ".bodycast-route-unknown");
    const routeStages = readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."));

    expect(interrupted.status, `${interrupted.stdout}\n${interrupted.stderr}`).toBe(75);
    expect(readFileSync(fixture.routes + "/bodycast.caddy", "utf8"))
      .toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "app-role"), "utf8").trim()).toBe("web");
    expect(readFileSync(path.join(fixture.root, "worker-role"), "utf8").trim()).toBe("owner");
    expect(existsSync(unknownMarker)).toBe(false);
    expect(routeStages).toHaveLength(1);

    const retry = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    expect(retry.status).not.toBe(0);
    expect(retry.stderr).toContain("A staged route exists without its unresolved marker; route ownership is ambiguous and automatic reconciliation is blocked.");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-candidate");
    expect(readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(1);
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

  it.skipIf(!bashAvailable)("restores the matching prior worker and route if interrupted committed-handoff cleanup fails", async () => {
    const fixture = prepareBlueGreenServingFixture();
    const { result: interrupted, signalPoint } = await interruptCommittedHandoffCleanup(fixture);
    const routeParent = path.dirname(fixture.routes);
    const unresolvedMarker = path.join(routeParent, ".bodycast-route-unknown");

    expect(interrupted.status, `${interrupted.stdout}\n${interrupted.stderr}`).toBe(75);
    expect(existsSync(signalPoint)).toBe(true);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-prod:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "app-role"), "utf8").trim()).toBe("owner");
    expect(readFileSync(path.join(fixture.root, "worker-status"), "utf8").trim()).toBe("exited");
    expect(existsSync(unresolvedMarker)).toBe(false);
    expect(readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(0);
    expectOneWorkerOwnerAcrossTransitions(fixture);

    const retry = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route; bodycast_current_serving_upstream",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    expect(retry.status, `${retry.stdout}\n${retry.stderr}`).toBe(0);
    expect(retry.stdout.trim()).toBe("bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("allows reverse slot retry after committed-handoff cleanup interruption restores the candidate owner and route", async () => {
    const fixture = prepareReverseBlueGreenServingFixture();
    const { result: interrupted, signalPoint } = await interruptCommittedHandoffCleanup(fixture);
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const routeParent = path.dirname(fixture.routes);
    const unresolvedMarker = path.join(routeParent, ".bodycast-route-unknown");

    expect(interrupted.status, `${interrupted.stdout}\n${interrupted.stderr}`).toBe(75);
    expect(existsSync(signalPoint)).toBe(true);
    expect(readFileSync(routePath, "utf8")).toContain("reverse_proxy bodycast-app-candidate:3000");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim())
      .toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "worker-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "worker-image-id"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "worker-sha"), "utf8").trim())
      .toBe(fixture.env.PREVIOUS_APP_RELEASE_SHA);
    expect(existsSync(unresolvedMarker)).toBe(false);
    expect(readdirSync(routeParent).filter((name) => name.startsWith(".bodycast-route-stage."))).toHaveLength(0);

    const retry = runFixture(fixture,
      "source scripts/production-route-primitives.sh; bodycast_reconcile_unknown_route; bodycast_current_serving_upstream",
      { BODYCAST_BLUE_GREEN_SERVING: "1" });
    expect(retry.status, `${retry.stdout}\n${retry.stderr}`).toBe(0);
    expect(retry.stdout.trim()).toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "worker-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "worker-image-id"), "utf8").trim()).toBe(PREVIOUS_IMAGE_ID);
    expect(readFileSync(path.join(fixture.root, "worker-sha"), "utf8").trim())
      .toBe(fixture.env.PREVIOUS_APP_RELEASE_SHA);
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
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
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
    expect(events.indexOf("canonical-main-fetch")).toBeLessThan(events.indexOf("live-route-mutation:serving"));
    expect(events.indexOf("live-route-mutation:serving")).toBeLessThan(events.indexOf("caddy-reload:serving"));
  }, 30_000);

  it.skipIf(!bashAvailable)("restores maintenance and fails if serving reload fails", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      FAIL_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("X-BodyCast-Deploy-Maintenance");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(result.stderr).toContain("Training serving did not finalize; the release marker is retained.");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("caddy-reload-failed:serving");
    expect(events).toContain("caddy-reload:maintenance");
    expect(events).toContain("public-probe:503:https://bodycast.example.test/");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 0 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("serves the exact schema-ready Training release without a Profile 1 currentness fence", () => {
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
    const databaseIdentity = events.indexOf("prisma-db-identity");
    const fenceStart = events.indexOf("unified-v4-fence-start");
    const finalMainFetch = events.lastIndexOf("canonical-main-fetch");
    const finalMaintenanceProbe = events.lastIndexOf("public-probe:503:https://bodycast.example.test/");
    const routeCommit = events.indexOf("live-route-mutation:serving");
    const reload = events.indexOf("caddy-reload:serving");
    const healthProbe = events.indexOf("public-probe:200:https://bodycast.example.test/api/health");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(databaseIdentity).toBeGreaterThanOrEqual(0);
    expect(databaseIdentity).toBeLessThan(finalMainFetch);
    expect(dockerLog).toContain(`BODYCAST_EXPECTED_PRISMA_DB_IDENTITY=${PRODUCTION_DB_ENDPOINT_IDENTITY}`);
    expect(dockerLog).toContain("--assert-prisma-database-identity");
    expect(dockerLog).not.toContain("--profile-id 1");
    expect(dockerLog).not.toContain("--wait-training-refresh-current");
    expect(dockerLog).not.toContain("--hold-currentness-fence");
    expect(events).not.toContain("training-refresh-current-wait");
    expect(events).not.toContain("unified-v4-fence-ready");
    expect(fenceStart).toBe(-1);
    expect(finalMainFetch).toBeLessThan(routeCommit);
    expect(finalMainFetch).toBeLessThan(finalMaintenanceProbe);
    expect(finalMaintenanceProbe).toBeLessThan(routeCommit);
    expect(routeCommit).toBeLessThan(reload);
    expect(reload).toBeLessThan(healthProbe);
    expect(events).not.toContain("public-probe:200:https://bodycast.example.test/api/readiness");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("migration-context-pin");
  }, 30_000);

  it.skipIf(!bashAvailable)("opens schema-ready Training traffic even when Profile 1 currentness is stale", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      FAIL_TRAINING_REFRESH_CURRENT_WAIT: "1",
      FAIL_TRAINING_V4_CHECK: "1",
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8"))
      .toContain("reverse_proxy bodycast-app-prod:3000");
    expect(existsSync(markerPath)).toBe(false);
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events).toContain("prisma-db-identity");
    expect(events).toContain("live-route-mutation:serving");
    expect(events).not.toContain("training-refresh-current-wait");
    expect(events).not.toContain("training-refresh-current-timeout");
    expect(events).not.toContain("unified-v4-fence-start");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("--assert-prisma-database-identity");
    expect(dockerLog).not.toContain("--wait-training-refresh-current");
    expect(dockerLog).not.toContain("--hold-currentness-fence");
  }, 30_000);

  it.skipIf(!bashAvailable)("serves the exact Training session-context V3 app-ready release", () => {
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
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    expect(events).toContain("prisma-db-identity");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8"))
      .toContain("--assert-prisma-database-identity");
    expect(existsSync(markerPath)).toBe(false);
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

  it.skipIf(!bashAvailable)("reconciles a failed schema-ready Training serving reload", () => {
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
    expect(events).toContain("prisma-db-identity");
    expect(events).not.toContain("unified-v4-fence-start");
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("update --restart=no bodycast-app-prod");
    expect(dockerLog).not.toContain("stop --time 5 bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps the serving route terminal when final Training route verification fails", () => {
    const { fixture, trainingReleaseSha, markerPath } = prepareTrainingServeFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
      CANDIDATE_SHA: trainingReleaseSha,
      CORRUPT_ROUTE_AFTER_SERVING_RELOAD: "1",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Training serving completed, but final route verification failed");
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("fixture route changed");
    expect(existsSync(markerPath)).toBe(true);
    expect(readdirSync(fixture.routes).filter((name) => name.startsWith(".bodycast-maintenance-backup."))).toHaveLength(1);
    expect(readFileSync(path.join(fixture.root, "app-status"), "utf8").trim()).toBe("healthy");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8").trim().split(/\r?\n/);
    expect(events).toContain("prisma-db-identity");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("caddy-reload:maintenance");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 5 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("rejects main movement before schema-ready Training route publication", () => {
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
    expect(events).toContain("main-advanced");
    expect(events).toContain("prisma-db-identity");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).not.toContain("live-route-mutation:serving");
  }, 30_000);

  it.skipIf(!bashAvailable)("restores maintenance if schema-ready Training route health fails", () => {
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
    expect(events).toContain("prisma-db-identity");
    expect(events).not.toContain("unified-v4-fence-start");
    expect(events).toContain("caddy-reload:maintenance");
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
    expect(result.stderr).toContain(`Refusing stale release SHA ${unknownSha}`);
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
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh serve", {
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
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
    expect(result.stderr).toContain("Training serving did not finalize; the release marker is retained.");
  }, 30_000);

  it.skipIf(!bashAvailable)("fails the watcher-safety invariant if candidate staging moves under the live routes directory", () => {
    const { fixture, trainingReleaseSha } = prepareTrainingServeFixture();
    writeFileSync(path.join(fixture.routes, "bodycast.caddy"), maintenanceRoute());
    writeFileSync(path.join(fixture.root, "active-route"), "maintenance\n");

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
      BODYCAST_DEPLOY_SHA: trainingReleaseSha,
      DEPLOY_SHA: trainingReleaseSha,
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
