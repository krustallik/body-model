import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { bashExecutable } from "./helpers/production-release-cutover-fixture";

const deploySh = readFileSync(resolve("scripts/deploy.sh"), "utf8").replace(/\r\n/g, "\n");
const deployWorkflow = readFileSync(resolve(".github/workflows/deploy-production.yml"), "utf8").replace(/\r\n/g, "\n");
const ciWorkflow = readFileSync(resolve(".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n");
const preflightSh = readFileSync(resolve("scripts/deploy-preflight-schema.sh"), "utf8");
const migrateSh = readFileSync(resolve("scripts/deploy-migrate.sh"), "utf8");
const migrateGuard = readFileSync(resolve("scripts/run-prisma-migrate-with-lock-timeout.mjs"), "utf8");
const cutoverSh = readFileSync(resolve("scripts/production-traffic-cutover.sh"), "utf8");
const writerDrainSh = readFileSync(resolve("scripts/production-writer-drain.sh"), "utf8");
const trafficCheck = readFileSync(resolve("scripts/unified-v4-traffic-check.ts"), "utf8");
const routePrimitivesSh = readFileSync(resolve("scripts/production-route-primitives.sh"), "utf8");
const routePathSh = readFileSync(resolve("scripts/production-route-path.sh"), "utf8");
const releaseMarkerSh = readFileSync(resolve("scripts/production-release-marker.sh"), "utf8");
const composeYaml = readFileSync(resolve("docker-compose.prod.yml"), "utf8");
const modelForecastService = readFileSync(resolve("src/modules/model-forecast/model-forecast.service.ts"), "utf8");

describe("production maintenance-first deploy safety contracts", () => {
  it("uses the captured immutable image for an isolated schema-change predecessor", () => {
    expect(cutoverSh.replace(/\r\n/g, "\n")).toContain('if [[ "$schema_change_blue_green" == "1" ]]; then\n      # The isolated prior container may predate the current mutable slot tag.\n      # Its captured image ID is already pinned for rollback by deploy.sh.\n      previous_image_ref="$previous_app_image_id"\n    fi');
  });
  it.skipIf(!bashExecutable)("expects no live alias for a standby slot that the previous release stopped", () => {
    const assertion = (id: string, state: string) => {
      const harness = `
        ROOT_DIR=.
        docker() {
          case "$1 $2 $4" in
            "container inspect {{.Id}}") printf '%s\\n' '${id}' ;;
            "container inspect {{.State.Status}}") printf '%s\\n' '${state}' ;;
            "network inspect "*) printf '{}\\n' ;;
            *) return 1 ;;
          esac
        }
        node() { printf 'expected=%s' "$3"; }
        source <(tr -d '\\r' < scripts/production-route-primitives.sh)
        bodycast_assert_slot_alias bodycast-app-prod bodycast-app-prod
      `;
      return spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness], { encoding: "utf8" });
    };
    const id = "7".repeat(64);
    expect(assertion(id, "exited").stdout).toBe("expected=");
    expect(assertion(id, "running").stdout).toBe(`expected=${id}`);
    expect(assertion("malformed", "running").status).not.toBe(0);
  });
  it.skipIf(!bashExecutable)("does not mistake an image for a missing app slot", () => {
    const harness = `
      ROOT_DIR=.
      docker() {
        case "$1 $2" in
          "container inspect") return 1 ;;
          "network inspect") printf '{}\\n' ;;
          *) printf 'sha256:%064d\\n' 0 ;;
        esac
      }
      node() { [[ "$2" == bodycast-app-candidate && "$3" == "" ]]; }
      source <(tr -d '\\r' < scripts/production-route-primitives.sh)
      bodycast_assert_slot_alias bodycast-app-candidate bodycast-app-candidate
    `;
    const result = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  });
  it("rotates the candidate between the two slots resolved from the exact live route", () => {
    expect(deploySh).toContain('previous_upstream="$(bodycast_current_serving_upstream)"');
    expect(deploySh).toContain("bodycast-app-prod)");
    expect(deploySh).toContain('candidate_service="app-candidate"');
    expect(deploySh).toContain("bodycast-app-candidate)");
    expect(deploySh).toContain('candidate_service="app"');
    expect(deploySh).toContain('if [[ "$candidate_service" == "app-candidate" ]]; then compose_candidate "$@"; else compose "$@"; fi');
    expect(cutoverSh).toContain('bodycast-app-prod:bodycast-app-candidate)');
    expect(cutoverSh).toContain('bodycast-app-candidate:bodycast-app-prod)');
  });

  it("confirms public maintenance before draining the matching worker and isolating the prior app", () => {
    const maintenanceStart = cutoverSh.indexOf("enter_maintenance() {");
    const maintenanceEnd = cutoverSh.indexOf('\nif [[ "$MODE" == "maintenance" ]]', maintenanceStart);
    const maintenance = cutoverSh.slice(maintenanceStart, maintenanceEnd);
    const routeCheck = maintenance.indexOf("bodycast_verify_exact_maintenance_route");
    const workerDrain = maintenance.indexOf("bodycast_drain_training_migration_worker || return 1");
    const appIsolation = maintenance.indexOf("--isolate-preserved-app");
    const workerFunctionStart = cutoverSh.indexOf("bodycast_drain_training_migration_worker() {");
    const workerFunctionEnd = cutoverSh.indexOf("\nbodycast_restore_blue_green_worker_owner()", workerFunctionStart);
    const workerDrainFunction = cutoverSh.slice(workerFunctionStart, workerFunctionEnd);

    expect(maintenanceStart).toBeGreaterThan(-1);
    expect(maintenanceEnd).toBeGreaterThan(maintenanceStart);
    expect(routeCheck).toBeGreaterThan(-1);
    expect(workerDrain).toBeGreaterThan(routeCheck);
    expect(appIsolation).toBeGreaterThan(workerDrain);
    expect(workerDrainFunction).toContain("bodycast_verify_exact_maintenance_route");
    expect(workerDrainFunction).toContain("bodycast_probe_public_maintenance");
    expect(workerDrainFunction.indexOf("bodycast_stop_worker_owner")).toBeGreaterThan(
      workerDrainFunction.indexOf("bodycast_probe_public_maintenance"),
    );
    expect(workerDrainFunction).toContain('"$app_id" == "$captured_app_id"');
    expect(workerDrainFunction).toContain('bodycast_stop_worker_owner "$worker_id"');
    expect(workerDrainFunction.indexOf('docker network disconnect bodycast-backend-prod "$worker_id"')).toBeGreaterThan(
      workerDrainFunction.indexOf('bodycast_stop_worker_owner "$worker_id"'),
    );
    expect(workerDrainFunction.indexOf('"$worker_state" == exited && "$worker_restart" == no')).toBeGreaterThan(-1);
    expect(workerDrainFunction.indexOf('"$worker_state" == exited && "$worker_restart" == no')).toBeLessThan(
      workerDrainFunction.indexOf('docker network disconnect bodycast-backend-prod "$worker_id"'),
    );
    expect(cutoverSh).toContain('docker update --restart=no "$worker_target"');
    expect(cutoverSh).toContain('docker stop --time 10 "$worker_target"');
    expect(writerDrainSh).toContain('"${BODYCAST_PRODUCTION_MIGRATION_MANIFEST_ID:-}" == "training-session-context-v1"');
    expect(writerDrainSh).toContain("load_captured_app_identity || blockers+=(\"The exact captured prior app cannot be resolved during maintenance recovery.\")");
  });

  it.skipIf(!bashExecutable)("stops only the inspected worker ID and resumes an already stopped worker", () => {
    const stopStart = cutoverSh.indexOf("bodycast_stop_worker_owner() {");
    const stopEnd = cutoverSh.indexOf("\nbodycast_drain_training_migration_worker()", stopStart);
    const stopFunction = cutoverSh.slice(stopStart, stopEnd);
    const workerId = "a".repeat(64);
    const harness = (state: string, restart: string, expectedId = workerId, listed = true) => [
      `state=${state}`,
      `restart=${restart}`,
      `worker_id=${workerId}`,
      `listed=${listed}`,
      'events=""',
      String.raw`docker() {
  if [[ "$1" == "ps" ]]; then [[ "$listed" != true ]] || printf '%s\n' bodycast-app-worker-prod; return 0; fi
  if [[ "$1" == "inspect" ]]; then
    case "$3" in
      *".Id"*) printf '%s' "$worker_id" ;;
      *".State.Status"*) printf '%s' "$state" ;;
      *"RestartPolicy.Name"*) printf '%s' "$restart" ;;
      *) return 1 ;;
    esac
    return 0
  fi
  if [[ "$1" == "update" ]]; then
    [[ "$2" == "--restart=no" && "$3" == "$worker_id" ]] || return 1
    restart=no; events="$events update-id"; return 0
  fi
  if [[ "$1" == "stop" ]]; then
    [[ "$4" == "$worker_id" ]] || return 1
    state=exited; events="$events stop-id"; return 0
  fi
  return 1
}`,
      stopFunction,
      `bodycast_stop_worker_owner "${expectedId}" || exit $?`,
      'printf "%s|%s|%s\\n" "$state" "$restart" "$events"',
    ].join("\n");
    const running = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness("running", "unless-stopped")], { encoding: "utf8" });
    expect(running.status, `${running.stdout}\n${running.stderr}`).toBe(0);
    expect(running.stdout.trim()).toBe("exited|no| update-id stop-id");

    const resumed = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness("exited", "no")], { encoding: "utf8" });
    expect(resumed.status, `${resumed.stdout}\n${resumed.stderr}`).toBe(0);
    expect(resumed.stdout.trim()).toBe("exited|no| update-id");

    const replaced = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness("running", "unless-stopped", "b".repeat(64))], { encoding: "utf8" });
    expect(replaced.status).not.toBe(0);
    expect(replaced.stdout).not.toContain("update-id");
    expect(replaced.stdout).not.toContain("stop-id");

    const missing = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness("exited", "no", workerId, false)], { encoding: "utf8" });
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).not.toContain("update-id");
    expect(missing.stdout).not.toContain("stop-id");
  });

  it("removes only a superseded worker-disabled schema candidate behind confirmed maintenance before writer drain", () => {
    const cleanupStart = deploySh.indexOf("remove_stale_schema_change_candidate() {");
    const cleanupEnd = deploySh.indexOf("\ncapture_migration_free_marker_for_rollback()", cleanupStart);
    const cleanup = deploySh.slice(cleanupStart, cleanupEnd);
    const callSite = deploySh.indexOf("    remove_stale_schema_change_candidate\n", cleanupEnd);
    const writerDrain = deploySh.indexOf("--assert-preserved-app-isolated", callSite);

    expect(cleanupStart).toBeGreaterThan(-1);
    expect(cleanupEnd).toBeGreaterThan(cleanupStart);
    expect(cleanup).toContain('[[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]] || return 0');
    expect(cleanup).toContain("bodycast_verify_exact_maintenance_route");
    expect(cleanup).toContain("bodycast_probe_public_maintenance");
    expect(cleanup).toContain('"$candidate_sha" != "$DEPLOY_SHA"');
    expect(cleanup).toContain('git merge-base --is-ancestor "$candidate_sha" "$DEPLOY_SHA"');
    expect(cleanup).toContain("BODYCAST_DISABLE_BACKGROUND_WORKERS=1");
    expect(cleanup).toContain('if ! candidate_ports="$(docker port "$candidate_id")"; then');
    expect(cleanup).toContain('docker update --restart=no "$candidate_id"');
    expect(cleanup).toContain('docker stop --time 10 "$candidate_id" >/dev/null || return 1');
    expect(cleanup).toContain('docker rm "$candidate_id"');
    expect(callSite).toBeGreaterThan(cleanupEnd);
    expect(writerDrain).toBeGreaterThan(callSite);
  });

  it.skipIf(!bashExecutable)("removes a stale candidate by captured container ID only after all recovery checks pass", () => {
    const cleanupStart = deploySh.indexOf("remove_stale_schema_change_candidate() {");
    const cleanupEnd = deploySh.indexOf("\ncapture_migration_free_marker_for_rollback()", cleanupStart);
    const cleanup = deploySh.slice(cleanupStart, cleanupEnd);
    const harness = [
      'BODYCAST_SCHEMA_CHANGE_BLUE_GREEN=1',
      'DEPLOY_SHA=' + "a".repeat(40),
      'candidate_container=bodycast-app-candidate',
      'candidate_service=app-candidate',
      'candidate_exists=true',
      'MOCK_STATE=running',
      'MOCK_RESTART=unless-stopped',
      'events=""',
      'bodycast_verify_exact_maintenance_route() { events="$events maintenance-route"; }',
      'bodycast_maintenance_marker_from_route() { printf marker; }',
      'bodycast_probe_public_maintenance() { [[ "$1" == marker ]] && events="$events maintenance-probe"; }',
      String.raw`docker() {
  if [[ "$1" == "ps" ]]; then
    [[ "$candidate_exists" == true ]] && printf '%s\n' bodycast-app-candidate
    return 0
  fi
  if [[ "$1" == "inspect" ]]; then
    local format="$3" target="$4"
    if [[ "$format" == *".Id"* ]]; then
      printf '%s|%s|%s|%s|%s|%s\n' "$(printf 'd%.0s' {1..64})" "sha256:$(printf 'e%.0s' {1..64})" "$(printf 'b%.0s' {1..40})" "$MOCK_STATE" healthy "$MOCK_RESTART"
    elif [[ "$format" == *".Config.Env"* ]]; then printf '%s\n' BODYCAST_DISABLE_BACKGROUND_WORKERS=1
    elif [[ "$format" == *".State.Status"* ]]; then printf '%s' "$MOCK_STATE"
    elif [[ "$format" == *"RestartPolicy.Name"* ]]; then printf '%s' "$MOCK_RESTART"
    else return 1; fi
    events="$events inspect:$target"
    return 0
  fi
  if [[ "$1" == "port" ]]; then [[ "$PORTS_UNKNOWN" != 1 ]]; return; fi
  if [[ "$1" == "update" ]]; then [[ "$2" == "--restart=no" && "$3" == "$(printf 'd%.0s' {1..64})" ]] || return 1; MOCK_RESTART=no; events="$events update:id"; return 0; fi
  if [[ "$1" == "stop" ]]; then [[ "$2" == "--time" && "$3" == 10 && "$4" == "$(printf 'd%.0s' {1..64})" ]] || return 1; MOCK_STATE=exited; events="$events stop:id"; return 0; fi
  if [[ "$1" == "rm" ]]; then [[ "$2" == "$(printf 'd%.0s' {1..64})" ]] || return 1; candidate_exists=false; events="$events rm:id"; return 0; fi
  return 1
}`,
      'git() { [[ "$1" == "cat-file" || "$1" == "merge-base" ]]; }',
      cleanup,
      'remove_stale_schema_change_candidate || exit $?',
      'printf "%s\\n" "$events"',
    ].join("\n");
    const result = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness], { encoding: "utf8" });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("maintenance-route maintenance-probe");
    expect(result.stdout, result.stderr).toContain("update:id stop:id rm:id");
    expect(result.stdout).toContain("Removed only the superseded");

    const stopped = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness.replace("MOCK_STATE=running", "MOCK_STATE=exited")], { encoding: "utf8" });
    expect(stopped.status, `${stopped.stdout}\n${stopped.stderr}`).toBe(0);
    expect(stopped.stdout).toContain("rm:id");

    const unknownPorts = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", `PORTS_UNKNOWN=1\n${harness}`], { encoding: "utf8" });
    expect(unknownPorts.status).not.toBe(0);
    expect(unknownPorts.stdout).not.toContain("stop:id");
    expect(unknownPorts.stderr).toContain("published-port state is UNKNOWN");
  });

  it.skipIf(!bashExecutable)("starts Blue-Green candidate apps with workers disabled", () => {
    const candidateStart = deploySh.indexOf('if [[ "$blue_green_serving" == "true" ]]; then\n  BODYCAST_DISABLE_BACKGROUND_WORKERS=1');
    const candidateStartEnd = deploySh.indexOf("\ncandidate_container_id=", candidateStart);
    const candidateStartBlock = deploySh.slice(candidateStart, candidateStartEnd);
    expect(candidateStart).toBeGreaterThan(-1);
    expect(candidateStartEnd).toBeGreaterThan(candidateStart);
    const harness = [
      'compose_app_slot() { printf "%s|%s" "${BODYCAST_DISABLE_BACKGROUND_WORKERS:-}" "$BODYCAST_DEPLOY_SHA"; }',
      'assert_current_main_sha() { :; }',
      'blue_green_serving=true',
      'DEPLOY_SHA=' + "a".repeat(40),
      'candidate_service=app',
      candidateStartBlock,
    ].join("\n");
    const result = spawnSync(bashExecutable ?? "bash", ["--noprofile", "--norc", "-c", harness], { encoding: "utf8" });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toBe(`1|${"a".repeat(40)}`);
  });

  it("keeps production deploy manual and owner-gated", () => {
    expect(deployWorkflow).toContain("workflow_dispatch:");
    expect(deployWorkflow).not.toMatch(/^  workflow_run:\s*$/m);
    expect(deployWorkflow).toContain('github.actor_id }}');
    expect(deployWorkflow).toContain('"126446430"');
    expect(deployWorkflow).toContain("assertTrustedOwnerWorkflowRun");
    expect(deployWorkflow).toContain('[[ "$CANDIDATE" =~ ^[0-9a-f]{40}$ && "$CANDIDATE" == "$MAIN_TIP" && "$RUN_SHA" == "$MAIN_TIP" ]]');
    expect(deployWorkflow).toContain('run.head_sha === candidate && run.head_branch === "main" && run.event === "push"');
    expect(deployWorkflow).toContain('latest.status !== "completed" || latest.conclusion !== "success"');
    expect(deployWorkflow).toContain('Latest ${path} run for the exact current main SHA is not successful.');
    expect(deployWorkflow).toContain('ci_run_id: ${{ steps.gate.outputs.ci_run_id }}');
    expect(deployWorkflow).toContain('ci_run_attempt: ${{ steps.gate.outputs.ci_run_attempt }}');
    expect(deployWorkflow).toContain('Download exact-SHA CI image');
    expect(deployWorkflow).toContain('name: bodycast-app-${{ needs.authorize.outputs.candidate_sha }}-${{ needs.authorize.outputs.ci_run_attempt }}');
    expect(deployWorkflow).toContain('run-id: ${{ needs.authorize.outputs.ci_run_id }}');
    const uploadedArtifactName = ciWorkflow.match(/- name: Retain exact-SHA production image[\s\S]*?\n          name: (.+)/)?.[1];
    const downloadedArtifactName = deployWorkflow.match(/- name: Download exact-SHA CI image[\s\S]*?\n          name: (.+)/)?.[1];
    expect(uploadedArtifactName?.replaceAll("github.sha", "needs.authorize.outputs.candidate_sha")
      .replaceAll("github.run_attempt", "needs.authorize.outputs.ci_run_attempt"))
      .toBe(downloadedArtifactName);
    expect(ciWorkflow).toContain('continue-on-error: true\n        uses: actions/upload-artifact');
    expect(ciWorkflow).toContain("- name: Save exact-SHA production image\n        if: github.event_name == 'push'\n        continue-on-error: true");
    const imageBuildStep = ciWorkflow.match(/- name: Build production Docker image[\s\S]*?\n      - name:/)?.[0] ?? "";
    expect(imageBuildStep).toContain('docker build --target production');
    expect(imageBuildStep).not.toContain('docker save');
    expect(ciWorkflow).toContain('run: docker save "bodycast-app:$RELEASE_SHA"');
    expect(deployWorkflow).not.toContain("if: needs.authorize.outputs.deploy_mode != 'schema-ready-serving'");
    expect(deployWorkflow).toContain("BODYCAST_SCHEMA_CHANGE_BLUE_GREEN=1");
    expect(deployWorkflow).toContain('scp -P "$SSH_PORT"');
    expect(deployWorkflow).toContain('trap cleanup_remote_ci_image EXIT');
    expect(deployWorkflow).toContain('"rm -f -- \'$REMOTE_IMAGE_TAR\'"');
    expect(deployWorkflow.indexOf('CI_IMAGE_TRANSFER_ATTEMPTED=1'))
      .toBeLessThan(deployWorkflow.indexOf('scp -P "$SSH_PORT"'));
    expect(ciWorkflow).toContain('docker build --target production --build-arg BODYCAST_RELEASE_SHA="$RELEASE_SHA" --tag "bodycast-app:$RELEASE_SHA" .');
    expect(ciWorkflow).toContain('if: github.event_name == \'push\'');
    expect(ciWorkflow).toContain('name: bodycast-app-${{ github.sha }}-${{ github.run_attempt }}');
    expect(ciWorkflow).toContain('retention-days: 90');
    expect(deployWorkflow).toContain('DEPLOY_MODE: ${{ needs.authorize.outputs.deploy_mode }}');
    expect(deployWorkflow).toContain('DEPLOY_MODE="${5:-}"');
    expect(deployWorkflow).toContain("'$ROUTES_PATH_B64' '$DEPLOY_MODE'");
    expect(deployWorkflow).toContain('BODYCAST_NON_SERVING_DEPLOY="$NON_SERVING"');
    expect(deployWorkflow).not.toContain("git checkout --detach --force");
    expect(deployWorkflow).toContain('git checkout --detach "$DEPLOY_SHA"');
    expect(deployWorkflow).toContain("migration_free_serving:");
    expect(deployWorkflow).toContain("evaluateProductionDeployGate");
    expect(deployWorkflow).toContain('migrationFreeServing: process.env.MIGRATION_FREE_SERVING === "true"');
    expect(deployWorkflow).toContain("deploy_mode=${result.mode}");
    expect(deployWorkflow).toContain("MODE=\"$(grep '^deploy_mode=' \"$GITHUB_OUTPUT\" | tail -n 1 | cut -d= -f2-)\"");
    expect(deployWorkflow).not.toMatch(/MODE="(?:non-serving|recovered-v4-serving|migration-free-serving|schema-ready-serving)"/);
    expect(deployWorkflow).not.toContain("expectedMode");
    const ownerIdentityAt = deployWorkflow.indexOf("assertTrustedOwnerWorkflowRun");
    const exactCandidateAt = deployWorkflow.indexOf('[[ "$CANDIDATE" =~ ^[0-9a-f]{40}$');
    const successfulCiAt = deployWorkflow.indexOf('latest.status !== "completed" || latest.conclusion !== "success"');
    const currentWorkflowShaAt = deployWorkflow.indexOf('[[ "$RUN_SHA" == "$MAIN_TIP" ]]');
    const typedGateAt = deployWorkflow.indexOf("const result = evaluateProductionDeployGate");
    expect(ownerIdentityAt).toBeGreaterThan(-1);
    expect(exactCandidateAt).toBeGreaterThan(ownerIdentityAt);
    expect(successfulCiAt).toBeGreaterThan(exactCandidateAt);
    expect(currentWorkflowShaAt).toBeGreaterThan(successfulCiAt);
    expect(typedGateAt).toBeGreaterThan(currentWorkflowShaAt);

  });

  it.skipIf(!bashExecutable)("passes only authorized serving modes through SSH and routes blue-green through the fenced runner", () => {
    const remoteScript = deployWorkflow.match(/REMOTE_SCRIPT="\$\(cat <<'REMOTE'\n([\s\S]*?)\n\s*REMOTE\n/)?.[1];
    expect(remoteScript).toBeTruthy();
      expect(remoteScript).toContain('DEPLOY_MODE="${5:-}"');
    expect(deployWorkflow).toContain("'$ROUTES_PATH_B64' '$DEPLOY_MODE'");

    const modeBlock = remoteScript!.match(/case "\$DEPLOY_MODE" in[\s\S]*?esac/)?.[0];
    expect(modeBlock).toBeTruthy();
    expect(modeBlock).not.toMatch(/^\s*non-serving\)/m);
    expect(modeBlock).toContain("blue-green-serving|migration-free-serving)");
    expect(modeBlock).toContain("BODYCAST_MIGRATION_FREE_CANDIDATE=1");
    expect(modeBlock).toContain('bash scripts/deploy.sh');
  });

  it("checks out current main before the production-job owner identity import", () => {
    for (const [label, workflow, jobName] of [
      ["deploy", deployWorkflow, "name: Deploy exact current-main SHA"],
    ] as const) {
      const job = workflow.slice(workflow.indexOf(jobName));
      const checkoutAt = job.indexOf("actions/checkout@");
      const identityAt = job.indexOf('from "./scripts/github-owner-identity.mjs"');
      const secretAt = job.search(/SSH_PRIVATE_KEY:/);
      expect(checkoutAt, label).toBeGreaterThan(-1);
      expect(identityAt, label).toBeGreaterThan(checkoutAt);
      expect(secretAt, label).toBeGreaterThan(identityAt);
    }
  });

  it("implements the approved maintenance-first state machine and live-route commit", () => {
    const states = [
      'release_state="PREPARE"',
      'release_state="MAINTENANCE_PUBLISHED_UNCONFIRMED"',
      'release_state="MAINTENANCE_CONFIRMED"',
      'release_state="PREVIOUS_RELEASE_CAPTURED"',
      'release_state="CANDIDATE_VERIFIED"',
      'release_state="SERVING_COMMIT"',
      'release_state="COMMITTED"',
    ].map((needle, index) => index === 4 || index === 6
      ? deploySh.lastIndexOf(needle)
      : deploySh.indexOf(needle));
    expect(states.every((index) => index >= 0)).toBe(true);
    expect(states).toEqual([...states].sort((left, right) => left - right));

    const routeReplaceAt = deploySh.indexOf('mv -f -- "$route_stage" "${CADDY_ROUTES_PATH%/}/bodycast.caddy"');
    const committedAt = deploySh.indexOf('release_state="COMMITTED"', routeReplaceAt);
    const trapDisarmAt = deploySh.indexOf("trap - ERR", committedAt);
    const reloadAt = deploySh.indexOf("docker exec gymbeam-caddy caddy reload", trapDisarmAt);
    const publicProbeAt = deploySh.indexOf("bodycast_probe_public_candidate_observational", reloadAt);
    expect(routeReplaceAt).toBeGreaterThan(states[4]);
    expect(committedAt).toBeGreaterThan(routeReplaceAt);
    expect(deploySh.slice(routeReplaceAt, committedAt + 'release_state="COMMITTED"'.length))
      .toContain('fi\nrelease_state="COMMITTED"');
    expect(trapDisarmAt).toBeGreaterThan(committedAt);
    expect(reloadAt).toBeGreaterThan(trapDisarmAt);
    expect(publicProbeAt).toBeGreaterThan(reloadAt);
    expect(deploySh.slice(reloadAt)).not.toContain("assert_current_main_sha");
    expect(deploySh.slice(reloadAt)).not.toContain("stop_candidate_fail_closed");
  });

  it("admits the exact V2 Training migration origin only through schema-ready handoff", () => {
    const schemaReadyMarkerGate = deploySh.slice(
      deploySh.indexOf('if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then\n    bodycast_verify_exact_maintenance_route'),
      deploySh.indexOf("else\n    bodycast_reconcile_unknown_route", deploySh.indexOf('if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then\n    bodycast_verify_exact_maintenance_route')),
    );
    const migrationFreeGateStart = deploySh.indexOf('if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" && "$marker_status" -ne 1 ]]');
    const trainingMarkerStart = deploySh.indexOf("    training-session-context-v1)", migrationFreeGateStart);
    const trainingMarkerEnd = deploySh.indexOf("    *)", trainingMarkerStart);
    const trainingMarkerCase = deploySh.slice(trainingMarkerStart, trainingMarkerEnd);
    const handoffCheckAt = deploySh.indexOf('node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check');
    const candidateStartAt = deploySh.indexOf('compose_app_slot up --no-build -d --no-deps --force-recreate "$candidate_service"');

    expect(schemaReadyMarkerGate).toContain('( ( "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" )');
    expect(schemaReadyMarkerGate).toContain('( "$BODYCAST_MARKER_SCHEMA_VERSION" == "3"');
    expect(schemaReadyMarkerGate).toContain('"$BODYCAST_MARKER_STATE" == "app-ready"');
    expect(schemaReadyMarkerGate).toContain('"$BODYCAST_MARKER_STATE" == "schema-applied"');
    expect(trainingMarkerCase).toContain('if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then');
    expect(trainingMarkerCase).toContain('( "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" )');
    expect(handoffCheckAt).toBeGreaterThan(-1);
    expect(candidateStartAt).toBeGreaterThan(handoffCheckAt);
  });

  it("serves the same migration SHA from its exact V2 app-ready marker without a docs-only descendant", () => {
    const schemaReadyStart = cutoverSh.indexOf("A schema-ready cutover serves the exact SHA that applied DDL");
    const schemaReadyCutover = cutoverSh.slice(schemaReadyStart, cutoverSh.indexOf('elif [[ "${BODYCAST_ONLINE_INBODY_EXPANSION:-0}" == "1"', schemaReadyStart));
    expect(schemaReadyStart).toBeGreaterThan(-1);
    expect(schemaReadyCutover).toContain('"$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1"');
    expect(schemaReadyCutover).toContain('"$BODYCAST_MARKER_STATE" == "app-ready"');
    expect(schemaReadyCutover).toContain('"$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha"');
    expect(schemaReadyCutover).toContain('marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH"');
  });

  it("reserves a bounded route window after the observed production fence verification time", () => {
    const transactionTimeoutMs = Number(trafficCheck.match(/const transactionTimeoutMs = (\d+)_000;/)?.[1]) * 1_000;
    const routeSafetyMarginMs = Number(trafficCheck.match(/const routeSafetyMarginMs = (\d+)_000;/)?.[1]) * 1_000;
    const minimumRouteBudgetMs = Number(trafficCheck.match(/const minimumRouteBudgetMs = (\d+)_000;/)?.[1]) * 1_000;
    const observedProductionVerificationMs = 185_000;
    expect(transactionTimeoutMs - observedProductionVerificationMs - routeSafetyMarginMs)
      .toBeGreaterThanOrEqual(minimumRouteBudgetMs);

    const fenceStart = cutoverSh.indexOf("coproc BODYCAST_TRAINING_V4_FENCE");
    const fenceBlock = cutoverSh.slice(fenceStart, cutoverSh.indexOf("  while (( SECONDS < fence_deadline", fenceStart));
    const runnerTimeouts = [...fenceBlock.matchAll(/timeout (\d+)s docker compose/g)].map((match) => Number(match[1]) * 1_000);
    const shellFenceDeadlineMs = Number(fenceBlock.match(/fence_deadline=\$\(\(SECONDS \+ (\d+)\)\)/)?.[1]) * 1_000;
    expect(runnerTimeouts.length).toBeGreaterThanOrEqual(2);
    expect(runnerTimeouts.every((timeoutMs) => timeoutMs === transactionTimeoutMs + routeSafetyMarginMs)).toBe(true);
    expect(shellFenceDeadlineMs).toBe(transactionTimeoutMs + routeSafetyMarginMs);
  });

  it("requires an exact uncached public maintenance response before stopping the old app", () => {
    expect(routePrimitivesSh).toContain('respond "BodyCast is temporarily unavailable while the model is updated." 503');
    expect(routePrimitivesSh).toContain('Cache-Control "no-store"');
    expect(routePrimitivesSh).toContain('X-BodyCast-Deploy-Maintenance "${maintenance_marker}"');
    expect(routePrimitivesSh).toContain("--max-redirs 0");
    expect(routePrimitivesSh).toContain('[[ "$status" != "503" ]]');
    expect(routePrimitivesSh).toContain("Public maintenance probe did not return the exact uncached per-attempt 503 response.");

    const confirmAt = deploySh.indexOf("publish_and_confirm_maintenance\n");
    const stopAt = deploySh.indexOf("stop_exact_app_container \"$previous_app_sha\"", confirmAt);
    const captureAt = deploySh.indexOf("capture_previous_release\n", confirmAt);
    const migratorCheckAt = deploySh.indexOf('CI_MIGRATOR_RELEASE_SHA="$(docker image inspect');
    const appBuildAt = deploySh.indexOf('docker image tag "$CI_IMAGE" "$candidate_image"', captureAt);
    expect(confirmAt).toBeGreaterThan(-1);
    expect(captureAt).toBeGreaterThan(confirmAt);
    expect(migratorCheckAt).toBeGreaterThan(-1);
    expect(migratorCheckAt).toBeLessThan(confirmAt);
    expect(appBuildAt).toBeGreaterThan(migratorCheckAt);
    expect(deploySh).not.toContain("compose --profile tools build migrate");
    expect(stopAt).toBeGreaterThan(appBuildAt);
    const publishDefinitionAt = deploySh.indexOf("publish_and_confirm_maintenance() {");
    const captureDefinitionAt = deploySh.indexOf("capture_previous_release() {");
    const publishBody = deploySh.slice(publishDefinitionAt, captureDefinitionAt);
    expect(publishBody).toContain("bodycast_probe_public_maintenance");
    expect(publishBody).toContain('release_state="MAINTENANCE_PUBLISHED_UNCONFIRMED"');
    expect(publishBody).toContain('release_state="MAINTENANCE_CONFIRMED"');
    const maintenanceFence = publishBody.lastIndexOf("assert_current_main_sha");
    const maintenanceMove = publishBody.indexOf('mv -f -- "$stage"', maintenanceFence);
    expect(maintenanceFence).toBeGreaterThan(-1);
    expect(maintenanceMove).toBeGreaterThan(maintenanceFence);
    expect(publishBody.slice(maintenanceFence, maintenanceMove + 'mv -f -- "$stage"'.length))
      .toMatch(/assert_current_main_sha[\s\S]*?mv -f -- "\$stage"/);
    const captureBody = deploySh.slice(captureDefinitionAt, deploySh.indexOf("\necho \"Preparing exact release"));
    expect(captureBody).toContain("docker image inspect --format '{{.Id}}' \"$previous_app_image_id\"");
    expect(captureBody).toContain('docker image tag "$previous_app_image_id" "$DEPLOY_ROLLBACK_IMAGE"');
    expect(captureBody).toContain('[[ "$pinned_image_id" == "$previous_app_image_id" ]]');
    expect(captureBody).not.toContain("docker commit");
    expect(captureBody).not.toContain("continuing with exact container-identity stop only");
  });

  it("loads the exact-SHA CI image before any serving-state mutation and never builds the app on the host", () => {
    const imageLoadAt = deploySh.indexOf('docker load --input "$BODYCAST_CI_IMAGE_TAR"');
    const maintenanceAt = deploySh.indexOf("publish_and_confirm_maintenance\n");
    expect(imageLoadAt).toBeGreaterThan(-1);
    expect(imageLoadAt).toBeLessThan(maintenanceAt);
    expect(deploySh).toContain('docker image inspect --format \'{{ index .Config.Labels "org.bodycast.release-sha" }}\' "$CI_IMAGE"');
    expect(deploySh).toContain('docker image tag "$CI_IMAGE" "$candidate_image"');
    expect(deploySh).toContain('trap cleanup_ci_image_sha_alias EXIT');
    const slotTagAt = deploySh.indexOf('docker image tag "$CI_IMAGE" "$candidate_image"');
    const slotImageCheckAt = deploySh.indexOf('[[ "$candidate_image_id" == "$CI_IMAGE_ID" ]]', slotTagAt);
    const aliasRemovalAt = deploySh.indexOf('docker image rm "$CI_IMAGE"', slotImageCheckAt);
    const candidateStartAt = deploySh.indexOf('candidate_start_attempted=true', aliasRemovalAt);
    expect(slotTagAt).toBeGreaterThan(-1);
    expect(slotImageCheckAt).toBeGreaterThan(slotTagAt);
    expect(aliasRemovalAt).toBeGreaterThan(slotImageCheckAt);
    expect(candidateStartAt).toBeGreaterThan(aliasRemovalAt);
    expect(deploySh).not.toContain('compose_app_slot build "$candidate_service"');
    expect(deploySh).toContain('compose_app_slot up --no-build -d --no-deps --force-recreate "$candidate_service"');
    expect(deploySh).toContain('export BODYCAST_MIGRATOR_IMAGE="$CI_MIGRATOR_IMAGE"');
    expect(deploySh).not.toContain("compose --profile tools build migrate");
  });

  it("never starts the DB and prevents Compose dependency startup during read-only preflight", () => {
    expect(deploySh).not.toMatch(/compose\s+up\s+-d\s+db\b/);
    expect(deploySh).not.toMatch(/compose\s+up\s+-d\s+\"\$DB/);
    expect(preflightSh).not.toMatch(/compose\s+up\s+-d\s+db\b/);
    expect(deploySh).toContain('compose_app_slot up --no-build -d --no-deps --force-recreate "$candidate_service"');
    expect(deploySh).toContain("Existing production database is unavailable; deploy will not start it.");
    expect(preflightSh).toContain('docker inspect --format');
    expect(preflightSh).toContain('run --rm --no-deps --entrypoint npx migrate prisma migrate status');
    expect(preflightSh).not.toMatch(/^\s*(?:compose.*run|npx|prisma)\s+.*prisma\s+migrate\s+deploy/m);
  });

  it("serves a blue-green app-only candidate on DB identity and health without Profile 1 gates", () => {
    expect(routePathSh).toContain('realpath -e -- "$requested_path"');
    expect(routePathSh).toContain('CADDY_ROUTES_PATH="$canonical_path"');
    expect(routePrimitivesSh).toContain('mktemp "${route_parent}/.bodycast-route-stage.XXXXXX"');
    expect(routePrimitivesSh).toContain('caddy validate --adapter caddyfile --config -');
    expect(routePrimitivesSh).not.toContain("bodycast_write_route");
    expect(deploySh).not.toContain("bodycast_write_route");
    expect(deploySh).not.toContain("bodycast_stage_route_config");

    const mainFenceAt = deploySh.lastIndexOf("assert_current_main_sha\nbodycast_assert_safe_routes_location");
    const routeStageCheckAt = deploySh.indexOf('[[ -f "$route_stage"', mainFenceAt);
    const commitAt = deploySh.indexOf("release_state=\"SERVING_COMMIT\"", routeStageCheckAt);
    expect(deploySh).not.toContain("run_v4_traffic_check");
    expect(deploySh).not.toContain("--hold-currentness-fence");
    expect(deploySh).toContain('bash "$ROOT_DIR/scripts/production-traffic-cutover.sh" migration-free-serving');
    const appOnlyCutoverStart = cutoverSh.indexOf('  if [[ "$migration_free_serving" == "true" && "$blue_green_serving" == "1" ]]; then');
    const currentnessPathStart = cutoverSh.indexOf("  # Hold the same profile advisory transaction lock", appOnlyCutoverStart);
    const appOnlyCutoverBlock = cutoverSh.slice(appOnlyCutoverStart, currentnessPathStart);
    const routePublishStart = cutoverSh.indexOf("publish_blue_green_candidate_route() {");
    const routePublishEnd = cutoverSh.indexOf("remove_staged_route_files() {", routePublishStart);
    const routePublishBlock = cutoverSh.slice(routePublishStart, routePublishEnd);
    expect(appOnlyCutoverStart).toBeGreaterThan(-1);
    expect(currentnessPathStart).toBeGreaterThan(appOnlyCutoverStart);
    expect(appOnlyCutoverBlock).toContain("bodycast_assert_production_db_identity_unchanged");
    expect(appOnlyCutoverBlock).toContain("bodycast_assert_prisma_database_identity_matches");
    expect(appOnlyCutoverBlock).toContain("bodycast_assert_migration_free_attestation_receipt");
    expect(appOnlyCutoverBlock).toContain('publish_blue_green_candidate_route "$staged_route" "$previous_route_stage" ""');
    expect(appOnlyCutoverBlock).not.toContain("--profile-id 1");
    expect(appOnlyCutoverBlock).not.toContain("--wait-training-refresh-current");
    expect(appOnlyCutoverBlock).not.toContain("--hold-currentness-fence");
    expect(routePublishBlock).toContain('bodycast_verify_exact_serving_route "$candidate_upstream"');
    expect(routePublishBlock).toContain("bodycast_probe_public_current_app");
    expect(trafficCheck).toContain("--owner-authorized-active-energy-convergence");
    expect(trafficCheck).toContain("--wait-training-refresh-generations");
    expect(trafficCheck).toContain("exact Prisma database identity");
    expect(trafficCheck).not.toContain("preTrainingMigration");
    expect(trafficCheck).toContain("if (profileId !== 1) throw new Error(\"The held production currentness fence is restricted to profile 1.\")");
    const identityAssertionStart = trafficCheck.indexOf("if (assertPrismaDatabaseIdentity");
    const identityAssertionEnd = trafficCheck.indexOf("if ((waitTrainingRefreshCurrent", identityAssertionStart);
    expect(identityAssertionStart).toBeGreaterThan(-1);
    expect(identityAssertionEnd).toBeGreaterThan(identityAssertionStart);
    expect(trafficCheck.slice(identityAssertionStart, identityAssertionEnd)).not.toContain("profileId !== 1");
    expect(trafficCheck).toContain("recalculateModelEpisode({ profileId, requireDependentStages: true })");
    expect(trafficCheck).toContain("rebuildUnifiedExperimentalPhysiologyStateV1({");
    expect(trafficCheck).toContain("fromDate: recalculation.effectiveReplayFromDate");
    expect(trafficCheck).toContain("targetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION");
    expect(trafficCheck.indexOf("recalculateModelEpisode({ profileId, requireDependentStages: true })"))
      .toBeLessThan(trafficCheck.indexOf("rebuildUnifiedExperimentalPhysiologyStateV1({"));
    expect(trafficCheck).toContain("generationsCurrent && (!waitTrainingRefreshCurrent || unifiedCurrent)");
    expect(trafficCheck).toContain("BODYCAST_TRAINING_REFRESH_WAITING");
    expect(trafficCheck).toMatch(/throw new Error\(waitTrainingRefreshCurrent\s*\?\s*"Timed out waiting for standard Health\/Training refresh and Unified currentness; no queue or source rows were changed\."/);
    expect(trafficCheck).toContain(': "Timed out waiting for standard Health/Training refresh generations; no queue or source rows were changed.");');
    expect(modelForecastService).toContain("if (!v4IsCurrent) return blockedV2");
    expect(modelForecastService).toContain("latestUnifiedRow?.modelRevision !== UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION");
    expect(mainFenceAt).toBeGreaterThan(-1);
    expect(routeStageCheckAt).toBeGreaterThan(mainFenceAt);
    expect(commitAt).toBeGreaterThan(routeStageCheckAt);
  });

  it("keeps the captured app alive and isolated until schema-change candidate cutover is verified", () => {
    expect(deployWorkflow).toContain("BODYCAST_SCHEMA_CHANGE_BLUE_GREEN=1");
    expect(deploySh).toContain('BODYCAST_SCHEMA_CAPTURE_TARGET_SHA="$schema_capture_target_sha"');
    expect(deploySh).toContain("The exact pre-DDL capture SHA is not bound to exactly one verified prior release marker chain.");
    expect(deploySh).toContain("matchesPreDdlCaptureMarkerWitnessChain");
    expect(cutoverSh).toContain('captureTargetSha: process.env.BODYCAST_SCHEMA_CAPTURE_TARGET_SHA');
    expect(cutoverSh).toContain("await readPreviousAppProvenanceFromStdin()");
    expect(cutoverSh).toContain("' < \"$capture\")\"");
    expect(cutoverSh).not.toContain("BODYCAST_VERIFIED_CAPTURE");
    expect(deploySh).toContain('&& ( "$BODYCAST_MIGRATION_FREE_CANDIDATE" != "1" || "$BODYCAST_NON_SERVING_DEPLOY" != "1" )');
    expect(deploySh).toContain('bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert-preserved-app-isolated');
    const markerHelperAt = deploySh.indexOf('source "$ROOT_DIR/scripts/production-release-marker.sh"');
    const markerWrapperAt = deploySh.indexOf("read_release_marker() {");
    const markerReadAt = deploySh.indexOf("if read_release_marker; then marker_status=0; else marker_status=$?; fi");
    const schemaGuardEnd = deploySh.indexOf("\n  else\n    bodycast_reconcile_unknown_route", markerReadAt);
    const handoffCheckAt = deploySh.indexOf('production-schema-deploy-handoff.mjs" --check', schemaGuardEnd);
    const candidateStartAt = deploySh.indexOf('BODYCAST_DEPLOY_SHA="$DEPLOY_SHA" compose_app_slot up', handoffCheckAt);
    expect(markerHelperAt).toBeGreaterThan(-1);
    expect(markerWrapperAt).toBeGreaterThan(markerHelperAt);
    expect(markerReadAt).toBeGreaterThan(markerWrapperAt);
    expect(deploySh.slice(markerReadAt, schemaGuardEnd)).not.toContain('BODYCAST_MARKER_DEPLOY_SHA" == "$DEPLOY_SHA"');
    expect(handoffCheckAt).toBeGreaterThan(schemaGuardEnd);
    expect(candidateStartAt).toBeGreaterThan(handoffCheckAt);

    const isolateStart = writerDrainSh.indexOf("isolate_captured_app() {");
    const isolateEnd = writerDrainSh.indexOf("if [[ \"$MODE\" == \"--report-preserved-app-isolated\"", isolateStart);
    const isolateBlock = writerDrainSh.slice(isolateStart, isolateEnd);
    expect(isolateBlock).toContain("bodycast_verify_exact_maintenance_route");
    expect(isolateBlock).toContain("bodycast_probe_public_maintenance");
    expect(isolateBlock).toContain('docker network disconnect "$DB_NETWORK" "$app_id"');
    expect(isolateBlock.indexOf("bodycast_probe_public_maintenance")).toBeLessThan(isolateBlock.indexOf('docker network disconnect "$DB_NETWORK"'));

    const stopStart = cutoverSh.indexOf("stop_schema_change_previous_app_after_commit() {");
    const stopEnd = cutoverSh.indexOf("restore_blue_green_prior_route() {", stopStart);
    const stopBlock = cutoverSh.slice(stopStart, stopEnd);
    expect(stopBlock).toContain('bodycast_verify_exact_serving_route "$candidate_upstream"');
    expect(stopBlock).toContain("bodycast_probe_public_candidate_observational");
    expect(stopBlock).toContain('docker stop --time 10 "$previous_container"');
    expect(stopBlock.indexOf("bodycast_probe_public_candidate_observational")).toBeLessThan(stopBlock.indexOf('docker stop --time 10 "$previous_container"'));

    const handoffStart = cutoverSh.indexOf("bodycast_handoff_blue_green_worker_owner() {");
    const handoffEnd = cutoverSh.indexOf("bodycast_abort_blue_green_worker_handoff() {", handoffStart);
    const handoffBlock = cutoverSh.slice(handoffStart, handoffEnd);
    expect(handoffBlock).toContain('if [[ "$previous_owner_kind" == "isolated" ]]; then');
    expect(handoffBlock).toContain("restore_blue_green_prior_route");
    expect(handoffBlock).toContain("stop_schema_change_previous_app_after_commit");

    const maintenanceStart = cutoverSh.indexOf("publish_maintenance_route() {");
    const maintenanceEnd = cutoverSh.indexOf("capture_pre_ddl_previous_release() {", maintenanceStart);
    const maintenanceBlock = cutoverSh.slice(maintenanceStart, maintenanceEnd);
    expect(maintenanceBlock).toContain('if [[ "${BODYCAST_PRESERVE_PRIOR_APP:-0}" == "1" ]]');
    expect(maintenanceBlock).toContain("timeout -k 5s 90s docker exec gymbeam-caddy caddy reload");
    expect(maintenanceBlock).toContain("the prior app remains attached and migrations are blocked");
    expect(maintenanceBlock.indexOf("Caddy did not complete its bounded graceful maintenance drain"))
      .toBeLessThan(maintenanceBlock.indexOf("bodycast_probe_public_maintenance"));
  });

  it("leaves pre-commit failures fail-closed without assuming the prior runtime can be reproduced", () => {
    const failureAt = deploySh.indexOf("release_failure() {");
    const failureEnd = deploySh.indexOf("trap release_failure ERR", failureAt);
    const failureBody = deploySh.slice(failureAt, failureEnd);
    expect(failureBody).toContain('release_state" == "PREPARE"');
    expect(failureBody).toContain("traffic remains in maintenance");
    expect(failureBody).toContain("bodycast_probe_public_maintenance");
    expect(failureBody).toContain('maintenance_confirmed" == "true"');
    expect(failureBody).toContain("stop_candidate_fail_closed");
    expect(failureBody).toContain("Automatic prior-app restoration is disabled because this attempt has no proof of the exact prior runtime configuration.");
    expect(failureBody).not.toContain("compose up");
    expect(failureBody).not.toContain("publish_captured_previous_route");
    expect(failureBody).not.toContain("clear_bodycast_release_marker");
  });

  it("validates exact current main before reconnecting a captured prior app", () => {
    const maintenanceCheckStart = cutoverSh.indexOf("assert_pre_maintenance_migration_state() (");
    const maintenanceCheckEnd = cutoverSh.indexOf("\n}\n", maintenanceCheckStart);
    const maintenanceCheck = cutoverSh.slice(maintenanceCheckStart, maintenanceCheckEnd);
    const exactMainAt = maintenanceCheck.indexOf('bodycast_assert_current_main_sha "$target_sha"');
    const restoreAt = maintenanceCheck.indexOf('--restore-captured-app-network');

    expect(exactMainAt).toBeGreaterThan(-1);
    expect(restoreAt).toBeGreaterThan(-1);
    expect(exactMainAt).toBeLessThan(restoreAt);
  });

  it("reports post-commit public verification failure without rolling back the committed route", () => {
    expect(deploySh).toContain("post_commit_probe_failed=true");
    expect(deploySh).toContain('if [[ "${post_commit_probe_failed}" == "true" ]]');
    expect(deploySh).toContain('echo "Post-commit public verification failed; release remains committed and requires read-only investigation." >&2');
    const committedAt = deploySh.indexOf('release_state="COMMITTED"');
    expect(deploySh.slice(committedAt)).not.toContain("publish_and_confirm_maintenance");
    expect(deploySh.slice(committedAt)).not.toContain("stop_candidate_fail_closed");
  });

  it("removes only the candidate whose same-attempt identity was captured", () => {
    expect(deploySh).toContain('previous_app_container_id="$(docker inspect --format \'{{.Id}}\' "$APP_CONTAINER")"');
    expect(deploySh).toContain('candidate_container_id="$(docker inspect --format \'{{.Id}}\' "$candidate_container")"');
    const cleanupStart = deploySh.indexOf("stop_blue_green_candidate_fail_closed() {");
    const cleanupEnd = deploySh.indexOf("\nrelease_failure() {", cleanupStart);
    const cleanup = deploySh.slice(cleanupStart, cleanupEnd);
    expect(cleanupStart).toBeGreaterThan(-1);
    expect(cleanupEnd).toBeGreaterThan(cleanupStart);
    expect(cleanup).toContain('candidate_id" == "$candidate_container_id"');
    expect(cleanup).toContain('candidate_observed_image_id" == "$candidate_image_id"');
    expect(cleanup).toContain('candidate_sha" == "$DEPLOY_SHA"');
    expect(cleanup).toContain('compose_app_slot stop "$candidate_service"');
    expect(cleanup).not.toContain('compose_app_slot stop "$APP_SERVICE"');
  });

  it("keeps ordinary deploy migration-free and uses the owner-gated fixed migration script", () => {
    expect(deploySh).not.toMatch(/npx\s+prisma\s+migrate\s+deploy|prisma\s+migrate\s+deploy(?!\.)/);
    expect(deploySh).not.toMatch(/prisma\s+migrate\s+reset/);
    expect(deploySh).not.toMatch(/selection-v1|historical replay/i);
    expect(preflightSh).toContain("prisma migrate status");
    expect(preflightSh).not.toContain("--entrypoint npx migrate prisma migrate deploy");
    expect(deploySh).not.toContain("bodycast-production-operation");
    expect(deploySh).toContain("bodycast_acquire_production_release_lock");
    expect(deploySh).toContain("BODYCAST_MIGRATION_FREE_CANDIDATE");
    expect(deploySh).toContain("bodycast_capture_production_db_identity");
    expect(preflightSh).toContain("prisma migrate status");
    expect(preflightSh).toContain("Database schema is up to date");
    expect(preflightSh).not.toContain("BODYCAST_EXPECTED_MIGRATION_COUNT");
    expect(preflightSh).not.toContain('"_prisma_migrations"');
    expect(readFileSync(resolve("scripts/production-db-identity.sh"), "utf8"))
      .toContain("bodycast_assert_production_db_identity_unchanged");
    expect(migrateSh).toContain("authorization-envelope.json");
    expect(migrateSh).toContain("--before-ddl");
    expect(migrateSh).toContain("run-prisma-migrate-with-lock-timeout.mjs");
    expect(migrateGuard).toContain("writeDdlStartingMarker");
    expect(migrateGuard).toContain("acknowledgePrismaSpawn");
    expect(migrateGuard.indexOf("markerWriter({")).toBeLessThan(migrateGuard.indexOf('spawn("npx", ["prisma", "migrate", "deploy"]'));
    expect(migrateSh).not.toMatch(/compose\s+up\s+-d\s+db\b/);
    expect(migrateSh).not.toContain("bodycast-production-operation");
    expect(migrateGuard).toContain("verifyFinalGuardReceipt");
    expect(migrateGuard).toContain("readPrismaDatabaseIdentity");
    expect(migrateGuard).toContain("assertPrismaTargetMatchesSignedIdentity");
    expect(migrateGuard).not.toContain("OIDC");
  });

  it("retains schema marker requirements and exact release image labels", () => {
    expect(deploySh).toContain('BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA');
    const scriptAt = deploySh.indexOf("production-schema-deploy-handoff.mjs");
    const checkAt = deploySh.indexOf("--check", scriptAt);
    const preflightAt = deploySh.indexOf('bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"', checkAt);
    const applyAt = deploySh.indexOf("--apply", checkAt);
    const exactShaAt = deploySh.indexOf('BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA', applyAt);
    expect(checkAt).toBeGreaterThan(-1);
    expect(preflightAt).toBeGreaterThan(checkAt);
    expect(applyAt).toBeGreaterThan(preflightAt);
    expect(exactShaAt).toBeGreaterThan(applyAt);
    expect(deploySh).toContain('BODYCAST_NON_SERVING_DEPLOY" == "1"');
    expect(deploySh).toContain('BODYCAST_MARKER_MANIFEST_ID" == "unified-v4-republication-v1"');
    expect(deploySh).toContain('BODYCAST_MARKER_MANIFEST_ID" == "training-mutation-ledger-refresh-queue-v1"');
    expect(deploySh).toContain('BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1"');
    expect(releaseMarkerSh).toContain("PRODUCTION_MIGRATION_MANIFESTS");
    expect(releaseMarkerSh).not.toContain('"auth-multiuser-v1"');
    expect(deploySh).toContain('write_bodycast_release_marker "$DEPLOY_SHA" app-ready');
    expect(migrateSh).toContain("read_bodycast_release_marker");
    expect(migrateSh).toContain("an existing production marker is not the verified live app-ready predecessor");
    expect(migrateSh).toContain('"$SOURCE_MARKER_DIGEST"');
    expect(releaseMarkerSh).toContain("Both current and legacy production release markers exist; state is ambiguous.");
    expect(migrateGuard).toContain('["prisma", "migrate", "deploy"]');
    expect(releaseMarkerSh).toMatch(/ddl-started\|schema-applied\|app-ready/);
    expect(composeYaml).toContain("org.bodycast.release-sha: ${BODYCAST_DEPLOY_SHA:-unknown}");
    expect(deploySh).toContain('[[ "$deployed_container_sha" == "$DEPLOY_SHA" ]]');
    expect(deploySh).toContain('[[ "$deployed_container_image_id" == "$candidate_image_id" ]]');
    expect(cutoverSh).toContain("SERVING_COMMIT_OCCURRED=true");
  });

  it("checks and advances compatible Auth markers only on the ordinary migration-free path", () => {
    const authCheck = deploySh.indexOf('BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1"');
    const schemaPreflight = deploySh.indexOf("run_schema_preflight", authCheck);
    const candidateImageTag = deploySh.indexOf('docker image tag "$CI_IMAGE" "$candidate_image"', schemaPreflight);
    const candidateHealthy = deploySh.indexOf('[[ "$candidate_healthy" == "true" ]]', candidateImageTag);
    const handoffApply = deploySh.indexOf('production-schema-deploy-handoff.mjs" --apply', candidateHealthy);
    const appReady = deploySh.indexOf('write_bodycast_release_marker "$DEPLOY_SHA" app-ready', handoffApply);
    const cutover = deploySh.indexOf('production-traffic-cutover.sh" migration-free-serving', appReady);

    expect(authCheck).toBeGreaterThan(-1);
    expect(deploySh).not.toContain("migration_free_expected_migration_count");
    expect(schemaPreflight).toBeGreaterThan(authCheck);
    expect(candidateImageTag).toBeGreaterThan(schemaPreflight);
    expect(candidateHealthy).toBeGreaterThan(candidateImageTag);
    expect(handoffApply).toBeGreaterThan(candidateHealthy);
    expect(appReady).toBeGreaterThan(handoffApply);
    expect(cutover).toBeGreaterThan(appReady);
    expect(deploySh).toContain("assert_previous_app_still_serving");
    expect(deploySh).toContain('bodycast_verify_exact_serving_route "$previous_upstream"');
    expect(deploySh).toContain("migration_free_marker_mode=auth");
  });

  it("serves compatible Training handoff markers through migration-free checks without applying migrations", () => {
    const markerCheck = deploySh.indexOf('production-schema-deploy-handoff.mjs" --check');
    const candidateImageTag = deploySh.indexOf('docker image tag "$CI_IMAGE" "$candidate_image"', markerCheck);
    const candidateHealthy = deploySh.indexOf('[[ "$candidate_healthy" == "true" ]]', candidateImageTag);
    const markerApply = deploySh.indexOf('production-schema-deploy-handoff.mjs" --apply', candidateHealthy);
    const migrationFreeCutover = deploySh.indexOf('bash "$ROOT_DIR/scripts/production-traffic-cutover.sh" migration-free-serving');

    expect(deploySh).toContain("training-session-context-v1)");
    expect(deploySh).toContain("migration_free_marker_mode=training");
    expect(deploySh).toContain('BODYCAST_MIGRATION_FREE_MARKER_MODE="$migration_free_marker_mode"');
    expect(deploySh).not.toContain("auth_multiuser_migration_free");
    expect(markerCheck).toBeGreaterThan(-1);
    expect(deploySh).toContain('elif [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" ]]; then');
    expect(deploySh).toContain('cannot use its own migration origin as the candidate');
    expect(deploySh).toContain("Migration-free Training handoff check did not admit the exact candidate.");
    expect(deploySh.indexOf("Migration-free Training handoff check did not admit")).toBeLessThan(
      deploySh.indexOf('docker image tag "$CI_IMAGE" "$candidate_image"'),
    );
    expect(candidateImageTag).toBeGreaterThan(markerCheck);
    expect(candidateHealthy).toBeGreaterThan(candidateImageTag);
    expect(markerApply).toBeGreaterThan(candidateHealthy);
    expect(migrationFreeCutover).toBeGreaterThan(markerApply);
    expect(deploySh).toContain("assert_previous_app_still_serving");
  });
});
