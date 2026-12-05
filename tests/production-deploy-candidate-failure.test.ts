import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CANDIDATE_IMAGE_ID,
  PREVIOUS_IMAGE_ID,
  PREVIOUS_SHA,
  WRONG_IMAGE_ID,
  bashAvailable,
  createFixture,
  runFixture,
  appState,
} from "./helpers/production-release-cutover-fixture";

function blueGreenCandidateOverrides(fixture: ReturnType<typeof createFixture>, overrides: Record<string, string> = {}) {
  return {
    DEPLOY_SHA: fixture.candidateSha,
    BODYCAST_MIGRATION_FREE_CANDIDATE: "1",
    BODYCAST_NON_SERVING_DEPLOY: "1",
    BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE: "fixture-token",
    ...overrides,
  };
}

describe("maintenance-first candidate verification failures", () => {
  it("reconfirms the prior app and route before marker restoration or candidate cleanup", () => {
    const deploy = readFileSync(path.resolve("scripts/deploy.sh"), "utf8");
    const releaseFailureStart = deploy.indexOf("release_failure() {");
    const releaseFailureEnd = deploy.indexOf("\ntrap release_failure ERR", releaseFailureStart);
    const releaseFailure = deploy.slice(releaseFailureStart, releaseFailureEnd);
    const previousAppCheck = releaseFailure.indexOf("assert_previous_app_still_serving");
    const previousRouteCheck = releaseFailure.indexOf('bodycast_verify_exact_serving_route "$previous_upstream"', previousAppCheck);
    const previousPublicProbe = releaseFailure.indexOf("bodycast_probe_public_current_app", previousRouteCheck);
    const markerRestore = releaseFailure.indexOf("restore_migration_free_marker_after_failed_release", previousPublicProbe);
    const candidateCleanup = releaseFailure.indexOf("stop_blue_green_candidate_fail_closed", markerRestore);

    expect(releaseFailureStart).toBeGreaterThan(-1);
    expect(releaseFailureEnd).toBeGreaterThan(releaseFailureStart);
    expect(previousAppCheck).toBeGreaterThan(-1);
    expect(previousRouteCheck).toBeGreaterThan(previousAppCheck);
    expect(previousPublicProbe).toBeGreaterThan(previousRouteCheck);
    expect(markerRestore).toBeGreaterThan(previousPublicProbe);
    expect(candidateCleanup).toBeGreaterThan(markerRestore);
  });

  it.skipIf(!bashAvailable)("cleans a failed Blue-Green readiness candidate only after confirming the old serving app and route", () => {
    const fixture = createFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const result = runFixture(fixture, "bash scripts/deploy.sh", blueGreenCandidateOverrides(fixture, {
      FAIL_CANDIDATE_LOCAL_HEALTH: "1",
    }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Migration-free candidate deploy failed; verifying the effective serving route before recovery.");
    expect(appState(fixture)).toEqual({ sha: PREVIOUS_SHA, imageId: PREVIOUS_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("false");
    expect(readFileSync(path.join(fixture.root, "candidate-app-status"), "utf8").trim()).toBe("exited");
    const events = readFileSync(path.join(fixture.root, "events.log"), "utf8");
    const failedReadiness = events.indexOf("candidate-local-health-failed");
    const priorPublicProbe = events.lastIndexOf("public-probe:200:https://bodycast.example.test/api/health");
    const candidateStop = events.indexOf("compose-stop-app-candidate");
    expect(failedReadiness).toBeGreaterThan(-1);
    expect(priorPublicProbe).toBeGreaterThan(failedReadiness);
    expect(candidateStop).toBeGreaterThan(priorPublicProbe);
    expect(events).not.toContain("direct-app-stop");
    expect(events.split(/\r?\n/)).not.toContain("compose-stop-app");
    expect(events).toContain(`ci-migrator-image-alias-removed:bodycast-migrator:${fixture.candidateSha}`);
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).not.toContain("build migrate");
  }, 30_000);

  it.skipIf(!bashAvailable)("retains the candidate when active Caddy route certainty is lost", () => {
    const fixture = createFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const dockerWrapper = String.raw`docker() {
  local status=0
  if "$FIXTURE_BIN/docker" "$@"; then status=0; else status=$?; fi
  if [[ "$*" == *"bodycast-app-candidate"* && "$*" == *"/api/health"* ]]; then
    printf '%s\n' bodycast-app-candidate > "$CADDY_LOADED_UPSTREAM_FILE"
  fi
  return "$status"
}
export -f docker
bash scripts/deploy.sh`;
    const result = runFixture(fixture, dockerWrapper, blueGreenCandidateOverrides(fixture, {
      FAIL_CANDIDATE_LOCAL_HEALTH: "1",
    }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Prior marker/app/route state is not fully verified");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "app-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("update --restart=no bodycast-app-candidate");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 0 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("leaves both route and candidate untouched when exact candidate cleanup fails", () => {
    const fixture = createFixture();
    const routePath = path.join(fixture.routes, "bodycast.caddy");
    const priorRoute = readFileSync(routePath, "utf8");
    const dockerWrapper = String.raw`docker() {
  if [[ "$1" == "update" && "$3" == "bodycast-app-candidate" ]]; then
    printf '%s\n' candidate-cleanup-update-failed >> "$EVENT_LOG"
    return 61
  fi
  "$FIXTURE_BIN/docker" "$@"
}
export -f docker
bash scripts/deploy.sh`;
    const result = runFixture(fixture, dockerWrapper, blueGreenCandidateOverrides(fixture, {
      FAIL_CANDIDATE_LOCAL_HEALTH: "1",
    }));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Candidate could not be safely removed; the prior route/app remain serving for operator inspection.");
    expect(readFileSync(routePath, "utf8")).toBe(priorRoute);
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.root, "caddy-loaded-upstream"), "utf8").trim()).toBe("bodycast-app-prod");
    expect(readFileSync(path.join(fixture.root, "app-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "candidate-app-present"), "utf8").trim()).toBe("true");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).toContain("candidate-cleanup-update-failed");
    expect(readFileSync(path.join(fixture.root, "docker.log"), "utf8")).not.toContain("stop --time 0 bodycast-app-prod");
  }, 30_000);

  it.skipIf(!bashAvailable)("stops a candidate when the final read-only schema check fails", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      FAIL_SECOND_SCHEMA_PREFLIGHT: "1",
    });

    expect(result.status).not.toBe(0);
    expect(appState(fixture)).toEqual({ sha: fixture.candidateSha, imageId: CANDIDATE_IMAGE_ID, status: "exited", present: "false" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).not.toContain("reverse_proxy");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8").match(/schema-preflight-no-deps/g)).toHaveLength(2);
  }, 30_000);

  it.skipIf(!bashAvailable)("deploys a healthy schema-compatible app while stale V4 stays runtime-blocked", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      FAIL_FINAL_V4_CHECK: "1",
    });

    expect(result.status).toBe(0);
    expect(appState(fixture)).toEqual({ sha: fixture.candidateSha, imageId: CANDIDATE_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("serving");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).toContain("reverse_proxy");
    expect(readFileSync(path.join(fixture.root, "events.log"), "utf8")).not.toContain("unified-v4-check");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps an unexpected release marker and maintenance after candidate health but before serving", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      ADD_MARKER_AFTER_CANDIDATE_START: "1",
    });

    expect(result.status).not.toBe(0);
    expect(appState(fixture)).toEqual({ sha: fixture.candidateSha, imageId: CANDIDATE_IMAGE_ID, status: "exited", present: "false" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).not.toContain("reverse_proxy");
    expect(readFileSync(path.join(fixture.repo, ".git", "bodycast-production-schema-cutover"), "utf8"))
      .toContain("state=ddl-started");
  }, 30_000);

  it.skipIf(!bashAvailable)("keeps an image-identity-mismatched candidate behind maintenance without stopping an unverified container", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/deploy.sh", {
      DEPLOY_SHA: fixture.candidateSha,
      BODYCAST_NON_SERVING_DEPLOY: "0",
      CANDIDATE_CONTAINER_IMAGE_MISMATCH: "1",
    });

    expect(result.status).not.toBe(0);
    expect(appState(fixture)).toEqual({ sha: fixture.candidateSha, imageId: WRONG_IMAGE_ID, status: "healthy", present: "true" });
    expect(readFileSync(path.join(fixture.root, "active-route"), "utf8").trim()).toBe("maintenance");
    expect(readFileSync(path.join(fixture.routes, "bodycast.caddy"), "utf8")).not.toContain("reverse_proxy");
    expect(result.stderr).toContain("Candidate cleanup blocked: the present app is not the exact candidate");
  }, 30_000);
});
