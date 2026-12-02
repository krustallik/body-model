import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const entrypoint = readFileSync(resolve("scripts/deploy-rehearsal.sh"), "utf8").replace(/\r\n/g, "\n");
const rehearsalModules = [
  "environment.sh",
  "runtime.sh",
  "migration.sh",
  "failure-scenarios.sh",
  "cutover-rollback.sh",
  "worker-handoff.sh",
  "evidence.sh",
  "cleanup.sh",
];
const moduleSource = /^([ \t]*)(?:source|\.)[ \t]+[^\r\n]*scripts\/deploy-rehearsal\/(environment|runtime|migration|failure-scenarios|cutover-rollback|worker-handoff|evidence|cleanup)\.sh[^\r\n]*$/gm;
const sourcedModules = [];
const wrapper = entrypoint.replace(moduleSource, (sourceLine, indent, moduleName) => {
  sourcedModules.push(`${moduleName}.sh`);
  const moduleText = readFileSync(resolve(`scripts/deploy-rehearsal/${moduleName}.sh`), "utf8").replace(/\r\n/g, "\n");
  return `${sourceLine}\n${moduleText.split("\n").map((line) => `${indent}${line}`).join("\n")}`;
});
const workflowFile = readFileSync(resolve(".github/workflows/deploy-rehearsal.yml"), "utf8").replace(/\r\n/g, "\n");
const workflowRunner = readFileSync(resolve("scripts/deploy-rehearsal/workflow-runner.sh"), "utf8").replace(/\r\n/g, "\n");
const migrationSafetyWorkflow = readFileSync(resolve(".github/workflows/production-migration-safety-ci.yml"), "utf8").replace(/\r\n/g, "\n");
const workflow = `${workflowFile}\n${workflowRunner}`;
const compose = readFileSync(resolve("docker-compose.prod.yml"), "utf8").replace(/\r\n/g, "\n");
const runbook = readFileSync(resolve("docs/development/production-deploy.md"), "utf8").replace(/\r\n/g, "\n");

function indexOf(source, fragment) {
  const index = source.indexOf(fragment);
  expect(index, `missing rehearsal cycle contract: ${fragment}`).toBeGreaterThanOrEqual(0);
  return index;
}

describe("isolated deployment rehearsal cycle contract", () => {
  it("syntax-checks every rehearsal shell module in the existing safety workflow", () => {
    expect(migrationSafetyWorkflow).toContain("for script in scripts/deploy-migrate.sh");
    expect(migrationSafetyWorkflow).toContain('bash -n "$script"');
    expect(migrationSafetyWorkflow).toContain("scripts/deploy-rehearsal.sh scripts/deploy-rehearsal/*.sh");
  });

  it("keeps runner-side orchestration outside the Actions inline expression block", () => {
    expect(workflowFile).toContain("SCENARIO: ${{ needs.authorize.outputs.scenario }}");
    expect(workflowFile).toContain("run: bash scripts/deploy-rehearsal/workflow-runner.sh");
    expect(workflowRunner).not.toContain("${{");
  });

  it("keeps one entrypoint and sources independently callable scenario modules in runtime order", () => {
    expect(sourcedModules).toEqual(rehearsalModules);
    expect(entrypoint).toContain("scripts/deploy-rehearsal/");
    expect(workflow).toContain("scripts/deploy-rehearsal.sh");
    expect(workflow).toContain("- worker-handoff");
    expect(workflow).toContain("- migration");
    expect(workflow).toContain("- failures");
    expect(workflow).toContain("- cutover-rollback");
    expect(entrypoint).toContain('REHEARSAL_SCENARIO="${7:-full}"');
    expect(entrypoint).toContain('|| "$REHEARSAL_SCENARIO" == migration');
    expect(entrypoint).toContain('|| "$REHEARSAL_SCENARIO" == failures');
    expect(entrypoint).toContain('|| "$REHEARSAL_SCENARIO" == cutover-rollback');
    expect(entrypoint).toContain('validate_rehearsal_evidence "$REHEARSAL_SCENARIO"');
    expect(wrapper).toContain('if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == failures ]]; then\n  run_failure_scenarios');
    expect(wrapper).toContain('if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == cutover-rollback ]]; then\n  run_cutover_rollback_scenario');
    expect(wrapper).toContain('if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == worker-handoff ]]; then\n  run_worker_handoff_scenarios');
    expect(wrapper).toContain('validate_worker_handoff_evidence() {');
    expect(workflow).toContain('token_phases=(forward reverse)');
    expect(workflow).toContain('scenario == "worker-handoff"');
    expect(workflow).toContain('scenario == "migration"');
    expect(workflow).toContain('scenario == "failures"');
    expect(workflow).toContain('scenario == "cutover-rollback"');
    expect(wrapper).toContain('validate_standalone_rehearsal_evidence() {');
    expect(wrapper).toContain('scenario == "migration"');
    expect(wrapper).toContain('scenario == "failures"');
    expect(wrapper).toContain('scenario == "cutover-rollback"');
    expect(wrapper).toContain('if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == migration ]]; then');
    expect(workflow).toContain('"readiness-rollback.tsv"');
    expect(workflow).toContain('"rollback-write-results.tsv"');
    expect(workflow).toContain('"populated-migration.tsv"');
    for (const [moduleName, scenario] of [
      ["migration.sh", "run_populated_migration_rehearsal"],
      ["failure-scenarios.sh", "run_failure_scenarios"],
      ["failure-scenarios.sh", "run_readiness_rollback_scenario"],
      ["failure-scenarios.sh", "run_candidate_start_failure_scenario"],
      ["failure-scenarios.sh", "run_database_readiness_rollback_scenario"],
      ["failure-scenarios.sh", "run_interrupted_cutover_scenario"],
      ["cutover-rollback.sh", "run_cutover_rollback_scenario"],
      ["worker-handoff.sh", "run_worker_handoff_scenarios"],
    ]) {
      const source = readFileSync(resolve(`scripts/deploy-rehearsal/${moduleName}`), "utf8").replace(/\r\n/g, "\n");
      expect(source).toMatch(new RegExp(`^${scenario}\\(\\) (?:\\{|\\()`, "m"));
      expect(wrapper).toMatch(new RegExp(`\\b${scenario}\\b`));
    }

    const failures = readFileSync(resolve("scripts/deploy-rehearsal/failure-scenarios.sh"), "utf8").replace(/\\r\\n/g, "\\n");
    const cutoverRollback = readFileSync(resolve("scripts/deploy-rehearsal/cutover-rollback.sh"), "utf8").replace(/\\r\\n/g, "\\n");
    const workerHandoff = readFileSync(resolve("scripts/deploy-rehearsal/worker-handoff.sh"), "utf8").replace(/\\r\\n/g, "\\n");
    const candidateStart = failures.slice(failures.indexOf("run_candidate_start_failure_scenario() {"), failures.indexOf("run_database_readiness_rollback_scenario() {"));
    const interruptedCutover = failures.slice(failures.indexOf("run_interrupted_cutover_scenario() {"), failures.indexOf("run_failure_scenarios() {"));
    expect(candidateStart).toContain("local docker_real");
    expect(interruptedCutover).toContain("local docker_real");
    expect(cutoverRollback.slice(0, cutoverRollback.indexOf("docker_shim_dir="))).toContain("local docker_real");
    const workerImageRestore = workerHandoff.indexOf('docker load --input "$CANDIDATE_TAR"');
    const workerImageCheck = workerHandoff.indexOf('docker image inspect --format', workerImageRestore);
    expect(workerImageRestore).toBeGreaterThanOrEqual(0);
    expect(workerImageCheck).toBeGreaterThan(workerImageRestore);
    expect(workerHandoff).toContain('docker image tag "bodycast-app:$DEPLOY_SHA" "bodycast-app-candidate:latest"');
    expect(workerHandoff.slice(0, workerHandoff.indexOf('start_ms="$(date +%s%3N)"')))
      .not.toContain('docker image tag "bodycast-app-candidate:latest" "bodycast-app:$DEPLOY_SHA"');
  });

  it("keeps app and database on internal networks and publishes only loopback Caddy", () => {
    expect(wrapper).toContain(
      "docker network create --internal gymbeam-internal",
    );
    expect(wrapper).toContain(
      "docker network create --opt com.docker.network.bridge.enable_ip_masquerade=false bodycast-rehearsal-publish",
    );
    expect(wrapper).toContain("--network bodycast-rehearsal-publish");
    expect(wrapper).toContain("docker network connect gymbeam-internal gymbeam-caddy");
    expect(wrapper).toContain('--publish "127.0.0.1:${https_port}:443"');
    expect(compose).toContain("backend:\n    name: bodycast-backend-prod\n    internal: true");
    expect(compose).toContain("shared-proxy:\n    external: true\n    name: gymbeam-internal");
  });

  it("gives the previous app time to drain in-flight requests after cutover", () => {
    const deploy = readFileSync(resolve("scripts/deploy.sh"), "utf8").replace(/\r\n/g, "\n");
    const gracefulStop = deploy.indexOf('if ! compose_app_slot stop "$target_service"');
    const emergencyStop = deploy.indexOf('docker stop --time 0 "$target_container"', gracefulStop);
    expect(compose).toContain("stop_grace_period: 1m");
    expect(gracefulStop).toBeGreaterThanOrEqual(0);
    expect(emergencyStop).toBeGreaterThan(gracefulStop);
  });

  it("cleans only known stale rehearsal resources after confirming the dedicated rootless daemon", () => {
    const rootlessGuard = indexOf(wrapper, 'if not isinstance(options, list) or "name=rootless" not in options:');
    const evidenceGuard = indexOf(wrapper, 'fail "this workflow attempt already has rehearsal state"');
    const cleanupStart = indexOf(wrapper, "cleanup_previous_rehearsal() {");
    const containerWhitelist = indexOf(wrapper, "bodycast-app-prod|bodycast-db-prod|bodycast-app-worker-prod|bodycast-app-candidate|gymbeam-caddy");
    const networkWhitelist = indexOf(wrapper, "bodycast-backend-prod|gymbeam-internal|bodycast-rehearsal-publish) stale_networks");
    const volumeWhitelist = indexOf(wrapper, '[[ "$name" == bodycast-postgres-prod ]]');
    const containerCleanup = indexOf(wrapper, 'docker rm --force "$name"');
    const cleanupCall = wrapper.lastIndexOf("cleanup_previous_rehearsal");
    const emptyGuard = indexOf(wrapper, 'fail "the rehearsal Docker daemon is not empty"');

    expect(rootlessGuard).toBeLessThan(cleanupStart);
    expect(evidenceGuard).toBeLessThan(cleanupStart);
    expect(cleanupStart).toBeLessThan(containerWhitelist);
    expect(containerWhitelist).toBeLessThan(networkWhitelist);
    expect(networkWhitelist).toBeLessThan(volumeWhitelist);
    expect(volumeWhitelist).toBeLessThan(containerCleanup);
    expect(containerCleanup).toBeLessThan(cleanupCall);
    expect(cleanupCall).toBeLessThan(emptyGuard);
    expect(wrapper).toContain('fail "unexpected container in the dedicated rehearsal daemon: $name"');
    expect(wrapper).toContain('fail "unexpected network in the dedicated rehearsal daemon: $name"');
    expect(wrapper).toContain('fail "unexpected volume in the dedicated rehearsal daemon: $name"');
    expect(wrapper).toContain("REHEARSAL_STALE_RESOURCES_CLEANED=");
  });

  it("requests a fresh protected rehearsal OIDC token immediately before each deploy phase", () => {
    expect(workflow).toContain('url.searchParams.set("audience", "bodycast-isolated-rehearsal")');
    expect(workflow).toContain("coproc REHEARSAL_SSH {");
    expect(workflow).toContain('token_phases=(readiness-rollback candidate-start-failure database-readiness-rollback interrupted-cutover cutover-rollback forward reverse)');
    expect(workflow).toContain('token_phases=(forward reverse)');
    expect(workflow).toContain('failures) token_phases=(readiness-rollback candidate-start-failure database-readiness-rollback interrupted-cutover)');
    expect(workflow).toContain('cutover-rollback) token_phases=(cutover-rollback)');
    expect(workflow).toContain('migration) token_phases=()');
    expect(workflow).toContain('SCENARIO="$(printf \'%s\' "$8" | base64 --decode)"');
    expect(workflow).toContain('"$CANDIDATE_IMAGE_TAR" "$BASE_IMAGE_TAR" "$SCENARIO"');
    expect(workflow).toContain('|| "$SCENARIO" == migration || "$SCENARIO" == failures');
    expect(workflow).toContain('|| "$SCENARIO" == cutover-rollback || "$SCENARIO" == worker-handoff');
    expect(workflow).toContain('if [[ "$line" == REHEARSAL_REQUEST_OIDC_TOKEN=* ]]; then');
    expect(workflow).toContain('phase="${line#REHEARSAL_REQUEST_OIDC_TOKEN=}"');
    expect(workflow).toContain('[[ "$phase" == "${token_phases[$token_phase]}" ]]');
    expect(workflow).toContain('OIDC_TOKEN="$(request_oidc_token)"');
    expect(workflow).toContain('printf \'%s\\n\' "$OIDC_TOKEN" >&"$ssh_input_fd"');
    expect(workflow).toContain("unset OIDC_TOKEN");
    expect(workflow).toContain('[[ "$token_phase" -eq "${#token_phases[@]}" ]]');
    expect(workflow).not.toContain("OIDC_TOKENS=()");

    const requestFunctionStart = indexOf(wrapper, "request_phase_token() {");
    const requestFunctionEnd = wrapper.indexOf("\n}", requestFunctionStart);
    expect(requestFunctionEnd).toBeGreaterThan(requestFunctionStart);
    const requestFunction = wrapper.slice(requestFunctionStart, requestFunctionEnd);
    expect(requestFunction).toContain("REHEARSAL_REQUEST_OIDC_TOKEN=%s\\n");
    expect(requestFunction).toContain('IFS= read -r -t 60 token');
    expect(requestFunction).toContain('[[ "$token" =~ ^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$ ]]');
    expect(requestFunction).toContain('printf \'%s\' "$token" > "$rehearsal_token_file"');
    expect(requestFunction).toContain('chmod 600 "$rehearsal_token_file"');
    expect(requestFunction).toContain('token_files+=("$rehearsal_token_file")');
    expect(requestFunction).toContain("unset token");

    const runAttemptStart = indexOf(wrapper, "run_attempt() {");
    const runAttemptEnd = wrapper.indexOf("\n}", runAttemptStart);
    const runAttempt = wrapper.slice(runAttemptStart, runAttemptEnd);
    expect(runAttempt.indexOf('request_phase_token "$phase" "$token_index"')).toBeLessThan(
      runAttempt.indexOf('bash scripts/deploy.sh'),
    );
    expect(runAttempt).toContain('BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE="$rehearsal_token_file"');
    const receiptRemoval = runAttempt.indexOf('rm -f -- "$receipt_file" || cleanup_status=1');
    const tokenRemoval = runAttempt.indexOf('rm -f -- "$rehearsal_token_file" || cleanup_status=1');
    expect(receiptRemoval).toBeGreaterThanOrEqual(0);
    expect(tokenRemoval).toBeGreaterThan(receiptRemoval);
    expect(runAttempt.slice(receiptRemoval, tokenRemoval)).not.toMatch(/\breturn\b/);
    expect(runAttempt).toContain('[[ ! -e "$receipt_file" && ! -L "$receipt_file" ]] || cleanup_status=1');
    expect(runAttempt).toContain('[[ ! -e "$rehearsal_token_file" && ! -L "$rehearsal_token_file" ]] || cleanup_status=1');
    expect(runAttempt).toContain('[[ "$cleanup_status" -eq 0 ]] || return 1');
    expect(wrapper).toContain("run_attempt readiness-rollback 0");
    expect(wrapper).toContain("run_attempt candidate-start-failure 1");
    expect(wrapper).toContain("run_attempt database-readiness-rollback 2");
    expect(wrapper).toContain("run_attempt interrupted-cutover 3");
    expect(wrapper).toContain("run_attempt cutover-rollback 4");
    expect(wrapper).toContain("run_attempt forward 5");
    expect(wrapper).toContain("run_attempt reverse 6");
  });

  it("reuses exact-SHA CI images for the candidate and immediate parent", () => {
    const sshConfiguration = indexOf(workflow, "- name: Verify rehearsal SSH settings and pin the isolated host");

    expect(workflow).toContain('process.stdout.write(`${latestSuccessful(".github/workflows/ci.yml", candidate, true)}\\t${latestSuccessful(".github/workflows/production-migration-safety-ci.yml", candidate)}\\t${latestSuccessful(".github/workflows/ci.yml", process.env.BASE_SHA, true)}\\n`);');
    expect(workflow).toContain('CANDIDATE="$DISPATCH_SHA" BASE_SHA="$BASE_SHA" node --input-type=module');
    expect(workflow).not.toContain("Checkout exact immediate-parent source");
    expect(workflow).not.toContain("Build exact immediate-parent production image");
    expect(workflow).not.toContain("Publish immediate-parent image for the isolated host");
    expect(workflow).not.toContain("BASE_IMAGE_ARTIFACT_ID");
    expect(workflow).toContain("base_ci_run_id: ${{ steps.gate.outputs.base_ci_run_id }}");
    expect(workflow).toContain("BASE_CI_RUN_ID: ${{ needs.authorize.outputs.base_ci_run_id }}");
    expect(workflow).toContain("BASE_CI_RUN_ATTEMPT: ${{ needs.authorize.outputs.base_ci_run_attempt }}");
    expect(workflow).toContain("CI_RUN_ID: ${{ needs.authorize.outputs.ci_run_id }}");
    expect(workflow).toContain("CI_RUN_ATTEMPT: ${{ needs.authorize.outputs.ci_run_attempt }}");
    expect(workflowRunner).toContain('const candidateName = `bodycast-app-${candidateSha}-${ciAttempt}`;');
    expect(workflowRunner).toContain('`/actions/runs/${ciRunId}/artifacts?per_page=100`');
    expect(workflowRunner).toContain('const baseName = `bodycast-app-${baseSha}-${baseCiAttempt}`;');
    expect(workflowRunner).toContain('`/actions/runs/${baseCiRunId}/artifacts?per_page=100`');
    expect(workflowRunner).toContain('id: matchingBase[0].id, name: baseName, runId: baseCiRunId, sha: baseSha');
    expect(workflowRunner).toContain('"The exact immediate-parent CI image artifact is missing or ambiguous."');
    expect(workflowRunner).toContain('workflow_run?.head_sha !== sha');
    expect(workflowRunner).toContain('process.stdout.write(`${candidate.id}\\t${candidate.digest}\\t${base.id}\\t${base.digest}\\n`);');
    expect(workflowRunner).toContain("request_artifact_url() {");
    expect(workflowRunner).toContain("unset ARTIFACT_URLS");
    expect(workflow).toContain('echo "- parent app image: reused from successful exact-SHA CI run $BASE_CI_RUN_URL (attempt $BASE_CI_RUN_ATTEMPT)"');
    expect(workflow).toContain("retention-days: 90");
    expect(sshConfiguration).toBeGreaterThan(-1);
  });

  it("runs the full rehearsal after authorization regardless of Prisma-tree differences", () => {
    const rehearsalStart = indexOf(workflow, "\n  rehearse:\n");
    const rehearsalJob = workflow.slice(rehearsalStart);

    expect(workflow).not.toContain("prisma_tree_unchanged");
    expect(workflow).not.toContain("skip-full-rehearsal");
    expect(rehearsalJob).toContain("needs: authorize");
    expect(rehearsalJob).toContain("if: needs.authorize.result == 'success'");
    expect(rehearsalJob).toContain("environment: bodycast-rehearsal");
    expect(rehearsalJob).toContain("id-token: write");
    expect(workflow).not.toContain('git diff --quiet "$BASE_SHA" "$DEPLOY_SHA" -- prisma/schema.prisma prisma/migrations');
    const hostIdleCheck = workflow.indexOf("An isolated rehearsal process is still active.");
    const noActiveProcessStatus = workflow.indexOf(String.raw`[[ \"\$pgrep_status\" -eq 1 ]]`);
    expect(hostIdleCheck).toBeGreaterThan(-1);
    expect(noActiveProcessStatus).toBeGreaterThan(hostIdleCheck);
    expect(noActiveProcessStatus).toBeLessThan(workflow.indexOf('echo "The isolated rehearsal host will fetch the two exact, checksummed GitHub artifacts directly."'));
    expect(workflow).not.toContain('dd if="$BODYCAST_REHEARSAL_CANDIDATE_CI_IMAGE_TAR"');
    expect(workflow).not.toContain('dd if="$BODYCAST_REHEARSAL_BASE_CI_IMAGE_TAR"');
    expect(workflowRunner).toContain("`https://api.github.com/repos/krustallik/body-model/actions/artifacts/${artifactId}/zip`");
    expect(workflowRunner).toContain('REHEARSAL_REQUEST_ARTIFACT=%s\\n');
    expect(workflowRunner).toContain("artifact_names=(candidate parent)");
    expect(workflowRunner).toContain("[[ \"$artifact\" == \"${artifact_names[$artifact_phase]}\" ]]");
    expect(workflowRunner).toContain("timeout 55m curl --fail --silent --show-error --location --proto '=https'");
    expect(workflowRunner).toContain('--max-redirs 2 --max-time 3250 --max-filesize "$image_max_bytes" --config -');
    const imageMemberSizeGuard = workflowRunner.indexOf('members[0].file_size > max_member_bytes');
    const imageMemberExtraction = workflowRunner.indexOf('archive.open(members[0])');
    const cacheFilesystemCheck = workflowRunner.indexOf("stat -c '%d' '$REMOTE_CACHE_PATH'");
    const remoteDiskPreflight = workflowRunner.indexOf('remote_disk_available_kib >= REHEARSAL_DISK_RESERVE_KIB + REHEARSAL_IMAGE_CACHE_PEAK_KIB');
    const firstArtifactDownload = workflowRunner.indexOf('download_image_artifact candidate');
    expect(workflowRunner).toContain(String.raw`[[ \"\$(stat -c '%d' '$REMOTE_HOME')\" == \"\$(stat -c '%d' '$REMOTE_CACHE_PATH')\" ]]`);
    expect(imageMemberSizeGuard).toBeGreaterThanOrEqual(0);
    expect(imageMemberSizeGuard).toBeLessThan(imageMemberExtraction);
    expect(remoteDiskPreflight).toBeGreaterThanOrEqual(0);
    expect(remoteDiskPreflight).toBeLessThan(firstArtifactDownload);
    expect(cacheFilesystemCheck).toBeGreaterThanOrEqual(0);
    expect(cacheFilesystemCheck).toBeLessThan(firstArtifactDownload);
    expect(workflowRunner).toContain('sha256sum --check --status');
    expect(workflowRunner).toContain('python3 - "$zip_path" "$partial_path" "$expected_name"');
    expect(workflowRunner).toContain('printf \'%s\\n%s\\n\' "$artifact_url" "$artifact_digest" >&"$ssh_input_fd"');
    expect(workflowRunner).toContain("unset artifact_url artifact_digest artifact_id");
    expect(workflowRunner).toContain("unset GH_TOKEN CANDIDATE_ARTIFACT_ID CANDIDATE_ARTIFACT_DIGEST BASE_ARTIFACT_ID BASE_ARTIFACT_DIGEST");
    expect(workflowRunner).not.toContain("REMOTE_COMMAND=.*GH_TOKEN");
    expect(workflowRunner).not.toContain("echo \"$CANDIDATE_ARTIFACT_URL\"");
    expect(workflowRunner).toContain("timeout 140m ssh");
    expect(workflow).toContain("timeout-minutes: 160");
    expect(workflow).toContain("REHEARSAL_HOST_HOME_DISK_AVAILABLE_KIB");
    expect(workflow).toContain("scenario:");
    expect(workflow).toContain("scenario == \"worker-handoff\"");
  });

  it("keeps duplicated SSH coprocess descriptors open through evidence streaming", () => {
    const inputDup = workflow.indexOf('exec {ssh_input_fd}>&"${REHEARSAL_SSH[1]}"');
    const outputDup = workflow.indexOf('exec {ssh_output_fd}<&"${REHEARSAL_SSH[0]}"');
    const readLoop = workflow.indexOf('while IFS= read -r -u "$ssh_output_fd" line; do');
    const inputClose = workflow.indexOf('exec {ssh_input_fd}>&-');
    const outputClose = workflow.indexOf('exec {ssh_output_fd}<&-');

    expect(inputDup).toBeGreaterThanOrEqual(0);
    expect(outputDup).toBeGreaterThanOrEqual(0);
    expect(readLoop).toBeGreaterThanOrEqual(0);
    expect(inputClose).toBeGreaterThanOrEqual(0);
    expect(outputClose).toBeGreaterThanOrEqual(0);
    expect(inputDup).toBeLessThan(readLoop);
    expect(outputDup).toBeLessThan(readLoop);
    expect(readLoop).toBeLessThan(inputClose);
    expect(readLoop).toBeLessThan(outputClose);
  });

  it("rechecks service state when Docker stats races with a container transition", () => {
    const start = indexOf(wrapper, "telemetry_loop() {");
    const end = indexOf(wrapper, "probe_loop & probe_pid=$!");
    const telemetry = wrapper.slice(start, end);
    const recheck = 'remaining_ids="$(docker ps --all --quiet --no-trunc 2>/dev/null)"';

    expect(telemetry).toContain('all_container_rows="$(docker ps --all --no-trunc --format \'{{.ID}}|{{.Names}}|{{.Label "com.docker.compose.oneoff"}}|{{.State}}|{{.Status}}\' 2>/dev/null)"');
    expect(telemetry).toContain('if [[ "${oneoff,,}" == true ]]; then continue; fi');
    expect(telemetry).toContain('container_states+="$container_id|$container_name|$container_running|$container_status"');
    expect(telemetry).toContain('if [[ "$container_running" == running ]]; then');
    expect(telemetry).toContain('if ! container_stat="$(docker stats');
    expect(telemetry.split(recheck)).toHaveLength(2);
    expect(telemetry).toContain('current_running="$(docker inspect --format \'{{.State.Running}}\' "$container_id" 2>/dev/null)"');
    expect(telemetry).toContain('false) continue ;;');
    expect(telemetry).toContain('true)\n              printf \'Docker stats failed for service container %.12s (%s) that remains running\\n\'');
    expect(telemetry).toContain('*)\n              printf \'Docker state recheck returned an unknown state for service container %.12s (%s)\\n\'');
    expect(telemetry).toContain('Docker stats failed for service container %.12s (%s) that remains running');
    expect(telemetry).toContain('"database telemetry query failed" > "$telemetry_failed"');
    expect(telemetry).toContain("return 1");
  });

  it("bounds rehearsal disk growth while preserving the host reserve", () => {
    expect(wrapper).toContain("readonly REHEARSAL_DISK_BUDGET_KIB=10485760");
    expect(wrapper).toContain("readonly REHEARSAL_DISK_RESERVE_KIB=10485760");
    expect(wrapper).toContain("readonly REHEARSAL_IMAGE_CACHE_PEAK_KIB=921600");
    expect(wrapper).toContain("REHEARSAL_DISK_MIN_START_KIB=$((REHEARSAL_DISK_BUDGET_KIB + REHEARSAL_DISK_RESERVE_KIB))");
    expect(wrapper).toContain('disk_available_kib >= REHEARSAL_DISK_RESERVE_KIB && cpu_count >= 2');
    expect(wrapper).toContain('stat -c \'%d\' "$HOME_REAL")" == "$(stat -c \'%d\' "$docker_root")"');
    expect(wrapper).toContain('disk_available_kib="$(df -Pk "$REHEARSAL_DOCKER_ROOT" | awk \'NR == 2 { print $4 }\')"');
    expect(wrapper).not.toContain('du -sk "$REHEARSAL_DOCKER_ROOT"');
    expect(wrapper).toContain('disk_available_kib >= REHEARSAL_DISK_MIN_START_KIB');
    expect(wrapper).toContain('(( current_available_kib >= start_available_kib - REHEARSAL_DISK_BUDGET_KIB ))');
    expect(wrapper).toContain('rehearsal_disk_budget_allows "$REHEARSAL_DISK_AVAILABLE_START_KIB" "$disk_available_kib"');
    expect(wrapper).toContain('disk_available_kib < REHEARSAL_DISK_RESERVE_KIB');
    expect(wrapper).toContain("setsid --wait bash -c '");
    expect(wrapper).toContain('printf \'starting\\n\' > "$deploy_pgid_file"');
    expect(wrapper).toContain('REHEARSAL_DEPLOY_START_FILE="$deploy_start_file"');
    expect(wrapper).toContain('[[ -e "$REHEARSAL_DEPLOY_START_FILE" ]] && exec bash scripts/deploy.sh');
    expect(wrapper).toContain('printf \'start\\n\' > "$deploy_start_file"');
    expect(wrapper).toContain('printf "%s\\n" "$$" > "$REHEARSAL_DEPLOY_PGID_FILE"');
    expect(wrapper).toContain('kill -TERM -- "-$deploy_pgid"');
    expect(wrapper).toContain('kill -0 -- "-$deploy_pgid"');
    expect(wrapper).toContain('[[ "$deploy_pgid" == starting && ! -e "$REHEARSAL_ROOT/run/deploy-start" ]] || return 1');
    expect(wrapper).toContain('pgrep -P "$parent" 2>/dev/null');
    expect(wrapper).toContain('[[ "$child" == "$protected_pid" || "$child" == "$scanner_pid" ]] || printf');
    expect(wrapper).toContain('children="$(rehearsal_child_pids "$root_pid" "$protected_pid" "$scanner_pid")"');
    expect(wrapper).toContain('[[ "$pgrep_status" -eq 1 ]] && return 0');
    expect(wrapper).toContain('[[ -e "/proc/$1" ]] && return 2');
    expect(wrapper).toContain('[[ -z "${2:-}" || "$parent" == "$2" ]] || return 2');
    expect(wrapper).toContain('kill -TERM "$process_pid"');
    expect(wrapper).toContain('kill -KILL "$process_pid"');
    expect(wrapper).toContain('command -v pgrep >/dev/null 2>&1 && command -v ps >/dev/null 2>&1');
    expect(wrapper).toContain('[[ "$process_state" != Z* ]]');
    expect(wrapper).toContain("command -v setsid >/dev/null 2>&1");
    expect(wrapper).toContain('running_containers="$(docker ps --quiet 2>/dev/null || true)"');
    expect(wrapper).toContain('docker kill "$container_id"');
    expect(wrapper).toContain('kill -STOP "$REHEARSAL_ENTRYPOINT_PID"');
    expect(wrapper).toContain('entrypoint_stop_sent=true');
    expect(wrapper).toContain('[[ "$process_state" == *T* ]]');
    expect(wrapper).toContain('if [[ "$entrypoint_stop_sent" == true ]]; then');
    expect(wrapper).toContain('kill -TERM "$REHEARSAL_ENTRYPOINT_PID"');
    expect(wrapper).toContain('kill -CONT "$REHEARSAL_ENTRYPOINT_PID"');
    const stopWriters = indexOf(wrapper, "stop_rehearsal_writers() {");
    const stopDeployGroup = indexOf(wrapper, "stop_rehearsal_deploy_group || writers_stopped=false");
    const stopDescendants = indexOf(wrapper, 'stop_rehearsal_descendants "$REHEARSAL_ENTRYPOINT_PID" "$monitor_pid" || writers_stopped=false');
    const stopContainers = indexOf(wrapper, 'docker kill "$container_id"');
    const stopEntrypoint = indexOf(wrapper, 'kill -TERM "$REHEARSAL_ENTRYPOINT_PID"');
    const continueEntrypoint = indexOf(wrapper, 'kill -CONT "$REHEARSAL_ENTRYPOINT_PID"');
    expect(stopWriters).toBeLessThan(stopDeployGroup);
    expect(stopDeployGroup).toBeLessThan(stopDescendants);
    expect(stopDescendants).toBeLessThan(stopEntrypoint);
    expect(stopEntrypoint).toBeLessThan(continueEntrypoint);
    expect(continueEntrypoint).toBeLessThan(stopContainers);
    expect(wrapper).toContain('echo "REHEARSAL_CLEANUP=DEFERRED_ACTIVE_DOCKER_WRITER" >&2');
    expect(wrapper).toContain("trap 'exit 143' TERM");
    expect(wrapper).toContain("grep -q '^DISK_BUDGET_FAILED '");
    expect(wrapper).toContain("REHEARSAL_DISK_BUDGET_FAILED=%s\\n");
    expect(wrapper).toContain('"$disk_budget_exceeded" == true');
    expect(wrapper).toContain('docker image prune --all --force');
    expect(wrapper).toContain('docker builder prune --all --force');
    expect(wrapper).toContain('REHEARSAL_DISK_RESERVE=verified available_kib:%s');
    const staleCleanup = wrapper.lastIndexOf("cleanup_previous_rehearsal\n");
    const baseline = wrapper.lastIndexOf("capture_rehearsal_disk_budget\n");
    const guardStart = wrapper.lastIndexOf("start_rehearsal_disk_budget_monitor\n");
    const runtimePreparation = wrapper.lastIndexOf("prepare_runtime_environment\n");
    expect(staleCleanup).toBeLessThan(baseline);
    expect(baseline).toBeLessThan(guardStart);
    expect(guardStart).toBeLessThan(runtimePreparation);
  });

  it("cleans secrets after failure and attempts every success-path teardown step", () => {
    expect(indexOf(wrapper, "unset auth_cookie_jar auth_response")).toBeLessThan(indexOf(wrapper, "cleanup_preflight() {"));
    const cleanupStart = indexOf(wrapper, "cleanup_rehearsal() {");
    const cleanupEnd = wrapper.indexOf("\n}", cleanupStart);
    expect(cleanupEnd).toBeGreaterThan(cleanupStart);
    const cleanup = wrapper.slice(cleanupStart, cleanupEnd);
    expect(wrapper).toContain("trap cleanup_rehearsal EXIT");
    expect(cleanup).toContain('stop_rehearsal_deploy_group || writers_stopped=false');
    expect(cleanup).toContain('stop_rehearsal_descendants "$REHEARSAL_ENTRYPOINT_PID" || writers_stopped=false');
    expect(cleanup).toContain('if [[ "$writers_stopped" != true ]]; then');
    expect(cleanup).toContain('REHEARSAL_CLEANUP=DEFERRED_ACTIVE_DOCKER_WRITER');
    expect(cleanup.indexOf("stop_rehearsal_deploy_group")).toBeLessThan(cleanup.indexOf("docker compose -f docker-compose.prod.yml"));
    expect(cleanup).toContain('for pid in "${probe_pid:-}" "${writer_pid:-}" "${telemetry_pid:-}" "${disk_budget_pid:-}" "${stopper_pid:-}"; do');
    expect(cleanup).toContain('kill "$pid"');
    expect(cleanup).toContain('wait "$pid"');
    const successCleanupStart = cleanup.indexOf('if [[ "$status" -eq 0 || "$disk_budget_exceeded" == true ]]; then');
    const composeCleanup = cleanup.indexOf('docker compose -f docker-compose.prod.yml --profile worker down --volumes --remove-orphans >/dev/null || cleanup_status=1');
    const containerCleanup = cleanup.indexOf('docker rm --force gymbeam-caddy >/dev/null || cleanup_status=1');
    const networkCleanup = cleanup.indexOf('docker network rm gymbeam-internal >/dev/null || cleanup_status=1');
    const publishNetworkCleanup = cleanup.indexOf('docker network rm bodycast-rehearsal-publish >/dev/null || cleanup_status=1');
    const successCleanupEnd = cleanup.indexOf("\n  fi\n", successCleanupStart);
    expect(compose).toContain('profiles: ["worker"]');
    expect(successCleanupStart).toBeGreaterThanOrEqual(0);
    expect(composeCleanup).toBeGreaterThan(successCleanupStart);
    expect(containerCleanup).toBeGreaterThan(composeCleanup);
    expect(networkCleanup).toBeGreaterThan(containerCleanup);
    expect(publishNetworkCleanup).toBeGreaterThan(networkCleanup);
    expect(successCleanupEnd).toBeGreaterThan(publishNetworkCleanup);
    const fileCleanup = indexOf(cleanup, 'rm -f -- .env "${token_files[@]}" "${route_header:-}" "${auth_cookie_jar:-}" "${auth_response:-}"');
    const evidenceArchive = cleanup.indexOf('tar --sort=name --mtime=\'UTC 1970-01-01\'');
    const evidenceRemovalGuard = cleanup.indexOf('rm -rf -- "$REHEARSAL_ROOT" || cleanup_status=1');
    expect(evidenceRemovalGuard).toBeGreaterThan(fileCleanup);
    expect(evidenceArchive).toBeGreaterThan(fileCleanup);
    expect(evidenceRemovalGuard).toBeGreaterThan(evidenceArchive);
    expect(cleanup).toContain('echo "REHEARSAL_CLEANUP=complete"');
    expect(cleanup).toContain('"$REHEARSAL_ROOT/run/profile-api-key.txt"');
    expect(cleanup).toContain('"$REHEARSAL_ROOT/run/profile-api-key-curl.conf"');
    expect(cleanup).toContain('echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2');
    expect(cleanup).toContain('echo "REHEARSAL_CLEANUP=INCOMPLETE" >&2');
    expect(cleanup).toContain('[[ "$status" -ne 0 ]] && exit "$status"');
    expect(wrapper).toContain('rm -f -- .env "${token_files[@]}" "${auth_cookie_jar:-}" "${auth_response:-}"');
  });

  it("requires readiness rollback before forward cutover and a healthy reverse slot rotation", () => {
    expect(wrapper).toContain('tail -n 40 "$REHEARSAL_ROOT/readiness-injection.log"');
    expect(wrapper).toContain('tail -n 60 "$REHEARSAL_ROOT/readiness-rollback.log"');
    const rollbackAttempt = indexOf(wrapper, "run_attempt readiness-rollback 0");
    const rollbackConfirmed = indexOf(wrapper, '[[ "$readiness_status" -ne 0 ]] || fail');
    const rollbackRouteCheck = indexOf(wrapper, '[[ "$(bodycast_current_serving_upstream)" == bodycast-app-prod ]]');
    const rollbackMarker = indexOf(wrapper, "REHEARSAL_PHASE=readiness-rollback");
    const startupFailureImageReload = wrapper.indexOf('docker load --input "$CANDIDATE_TAR"', rollbackMarker);
    const startupFailureImageVerified = wrapper.indexOf('fail "reloaded candidate image label does not match exact main SHA"', startupFailureImageReload);
    const startupFailureAttempt = indexOf(wrapper, "run_attempt candidate-start-failure 1");
    const startupFailureMarker = indexOf(wrapper, "REHEARSAL_PHASE=candidate-start-failure injected=true prior_slot=bodycast-app-prod candidate_absent=true");
    const startupFailureEvidence = indexOf(wrapper, '> "$candidate_start_failure_log"');
    const databaseReadinessReload = wrapper.indexOf('docker load --input "$CANDIDATE_TAR"', startupFailureMarker);
    const databaseReadinessImageVerified = wrapper.indexOf('fail "reloaded candidate image label does not match exact main SHA"', databaseReadinessReload);
    const databaseReadinessAttempt = indexOf(wrapper, "run_attempt database-readiness-rollback 2");
    const databaseReadinessMarker = indexOf(wrapper, "REHEARSAL_PHASE=database-readiness-rollback injected_database_unreachable=true prior_slot=bodycast-app-prod candidate_absent=true");
    const databaseReadinessEvidence = indexOf(wrapper, '> "$database_readiness_failure_log"');
    const interruptedImageReload = wrapper.indexOf('docker load --input "$CANDIDATE_TAR"', databaseReadinessMarker);
    const interruptedAttempt = indexOf(wrapper, "run_attempt interrupted-cutover 3");
    const interruptedMarker = indexOf(wrapper, "REHEARSAL_PHASE=interrupted-cutover signal=TERM prior_route_restored=true worker_owner_preserved=true");
    const interruptedEvidence = indexOf(wrapper, '> "$interrupted_cutover_log"');
    const candidateReload = wrapper.indexOf('docker load --input "$CANDIDATE_TAR"', interruptedMarker);
    const candidateRetag = wrapper.indexOf(
      'docker image tag "bodycast-app:$DEPLOY_SHA" "bodycast-app-candidate:latest"',
      candidateReload,
    );
    const writeRollback = indexOf(wrapper, "run_attempt cutover-rollback 4");
    const writeSurvived = indexOf(wrapper, 'REHEARSAL_PHASE=cutover-rollback injected_caddy_reload_failure=true app_write_survived=true');
    const forwardAttempt = indexOf(wrapper, "run_attempt forward 5");
    const forwardConfirmed = indexOf(wrapper, "assert_serving_slot bodycast-app-candidate bodycast-app-candidate");
    const reverseAttempt = indexOf(wrapper, "run_attempt reverse 6");
    const reverseConfirmed = indexOf(wrapper, "assert_serving_slot bodycast-app-prod bodycast-app-prod");
    const reverseMarker = indexOf(wrapper, "REHEARSAL_PHASE=green-to-blue");
    const passed = indexOf(wrapper, "REHEARSAL_RESULT=PASS");

    expect(rollbackAttempt).toBeLessThan(rollbackConfirmed);
    expect(rollbackConfirmed).toBeLessThan(rollbackRouteCheck);
    expect(rollbackRouteCheck).toBeLessThan(rollbackMarker);
    expect(rollbackMarker).toBeLessThan(writeRollback);
    expect(rollbackMarker).toBeLessThan(startupFailureAttempt);
    expect(rollbackMarker).toBeLessThan(startupFailureImageReload);
    expect(startupFailureImageReload).toBeLessThan(startupFailureAttempt);
    expect(startupFailureImageVerified).toBeLessThan(startupFailureAttempt);
    expect(startupFailureAttempt).toBeLessThan(startupFailureMarker);
    expect(startupFailureEvidence).toBeLessThan(startupFailureMarker);
    expect(startupFailureMarker).toBeLessThan(writeRollback);
    expect(startupFailureMarker).toBeLessThan(databaseReadinessReload);
    expect(databaseReadinessReload).toBeLessThan(databaseReadinessAttempt);
    expect(databaseReadinessImageVerified).toBeLessThan(databaseReadinessAttempt);
    expect(databaseReadinessAttempt).toBeLessThan(databaseReadinessMarker);
    expect(databaseReadinessEvidence).toBeLessThan(databaseReadinessMarker);
    expect(databaseReadinessMarker).toBeLessThan(interruptedImageReload);
    expect(interruptedImageReload).toBeLessThan(interruptedAttempt);
    expect(interruptedAttempt).toBeLessThan(interruptedMarker);
    expect(interruptedEvidence).toBeLessThan(interruptedMarker);
    expect(interruptedMarker).toBeLessThan(candidateReload);
    expect(candidateReload).toBeLessThan(candidateRetag);
    expect(candidateRetag).toBeLessThan(writeRollback);
    expect(writeRollback).toBeLessThan(writeSurvived);
    expect(writeSurvived).toBeLessThan(forwardAttempt);
    expect(forwardAttempt).toBeLessThan(forwardConfirmed);
    expect(forwardConfirmed).toBeLessThan(reverseAttempt);
    expect(reverseAttempt).toBeLessThan(reverseConfirmed);
    expect(reverseConfirmed).toBeLessThan(reverseMarker);
    expect(reverseMarker).toBeLessThan(passed);

    expect(wrapper).toContain("docker stop --time 0 bodycast-app-candidate");
    expect(wrapper).toContain('"$*" == *"up --no-build -d --no-deps --force-recreate app-candidate"*');
    expect(wrapper).toContain('if [[ "$start_failure_status" -ne 42 || ! -f "$start_failure_injected" ]]; then');
    expect(wrapper).toContain('BODYCAST_REHEARSAL_START_FAILURE_COMMANDS="$start_failure_command_log"');
    expect(wrapper).toContain('tail -n 40 "$REHEARSAL_ROOT/candidate-start-failure.log" >&2 || true');
    expect(wrapper).toContain('tail -n 10 "$start_failure_command_log" >&2 || true');
    expect(wrapper).toContain('> "$candidate_start_failure_log"');
    expect(wrapper).toContain('docker network inspect --format \'{{range .Containers}}{{println .Name}}{{end}}\' bodycast-backend-prod');
    expect(wrapper).toContain('docker network disconnect bodycast-backend-prod bodycast-app-candidate');
    expect(wrapper).toContain('for attempt in $(seq 1 3000); do');
    expect(wrapper).toContain('DEPLOY_SHA="$DEPLOY_SHA" BODYCAST_REHEARSAL_DATABASE_READINESS_INJECTED="$db_readiness_injected"');
    expect(wrapper).toContain('database_probe="$(docker compose -f docker-compose.prod.yml exec -T db sh -lc');
    expect(wrapper).toContain('database-readiness-failure\\tinjected\\tcandidate-db-network-disconnected');
    expect(wrapper).toContain('"scripts/production-traffic-cutover.sh migration-free-serving"*');
    expect(wrapper).toContain('kill -TERM "$target_pid"');
    expect(wrapper).toContain('bodycast_reconcile_unknown_route || fail "interrupted cutover could not reconcile the exact prior route"');
    expect(wrapper).toContain('[[ "$parent_worker_flag" != 1 && "$candidate_worker_flag" == 1 ]]');
    expect(wrapper).toContain('route_recovery_marker="$(dirname "$CADDY_ROUTES_PATH")/.bodycast-route-unknown"');
    expect(wrapper).toContain('[[ ! -e "$route_recovery_marker" && ! -L "$route_recovery_marker" ]]');
    expect(wrapper).toContain('interrupted_route_stages=("$(dirname "$CADDY_ROUTES_PATH")"/.bodycast-route-stage.*)');
    expect(wrapper).toContain('[[ "${#interrupted_route_stages[@]}" -eq 0 ]]');
    expect(wrapper).toContain('[[ "$state" == running && "$sha" == "$DEPLOY_SHA" ]]');
    expect(wrapper).toContain('[[ "$(docker inspect --format \'{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}\' bodycast-app-prod)" == healthy ]]');
    expect(wrapper).toContain('observed_sha="$(docker inspect --format \'{{index .Config.Labels "org.bodycast.release-sha"}}\' "$expected_container")"');
    expect(wrapper).toContain('curl --fail --silent --show-error --max-time 15 "https://localhost:$https_port/login"');
  });

  it("verifies a candidate Training write survives a failed Caddy cutover on the parent app", () => {
    const inject = indexOf(wrapper, '"${BODYCAST_REHEARSAL_INJECT_CUTOVER_FAILURE:-}" == 1');
    const launchDiagnostic = indexOf(wrapper, "printf 'deploy-launch\\tphase=%s");
    const deployCommand = indexOf(wrapper, 'DEPLOY_SHA="$DEPLOY_SHA" REHEARSAL_DEPLOY_PGID_FILE="$deploy_pgid_file"');
    const actualReload = indexOf(wrapper, '"$BODYCAST_REHEARSAL_REAL_DOCKER" "$@" >/dev/null');
    const candidateRouteVerify = indexOf(wrapper, 'bodycast_verify_exact_serving_route bodycast-app-candidate');
    const candidateWrite = wrapper.indexOf('/api/v1/training/sessions/start-dynamic', inject);
    const failureTimestamp = indexOf(wrapper, 'date +%s%3N > "$BODYCAST_REHEARSAL_CUTOVER_FAILURE_AT"');
    const rollbackAttempt = indexOf(wrapper, "run_attempt cutover-rollback 4");
    const parentRouteFile = wrapper.indexOf('bodycast_serving_upstream_from_route_file)" == bodycast-app-prod', rollbackAttempt);
    const parentLoadedRoute = wrapper.indexOf('bodycast_verify_exact_serving_route bodycast-app-prod', parentRouteFile);
    const parentIdentity = wrapper.indexOf('bodycast-app-prod)" == "$BASE_SHA"', parentLoadedRoute);
    const routeMarkerPath = wrapper.indexOf('route_recovery_marker="$(dirname "$CADDY_ROUTES_PATH")/.bodycast-route-unknown"', parentIdentity);
    const activeRead = wrapper.indexOf('api/v1/training/sessions/active', routeMarkerPath);
    const readback = wrapper.indexOf('The prior app did not read back the candidate-created Training session.', activeRead);
    const cancelSession = wrapper.indexOf('/api/v1/training/sessions/$session_id/cancel', readback);
    const cancelConfirmed = wrapper.indexOf('rollback_session_cancel_status" == 200', cancelSession);
    const reconcile = wrapper.indexOf('bodycast_reconcile_unknown_route \\', readback);
    const reconciledParentRoute = wrapper.indexOf('bodycast_current_serving_upstream)" == bodycast-app-prod', reconcile);
    const nullglob = wrapper.indexOf('shopt -s nullglob', reconciledParentRoute);
    const stageList = wrapper.indexOf('route_recovery_stages=("$(dirname "$CADDY_ROUTES_PATH")"/.bodycast-route-stage.*)', nullglob);
    const clearedRecoveryEvidence = wrapper.indexOf('! -e "$route_recovery_marker" && ! -L "$route_recovery_marker"', stageList);
    const noStageFiles = wrapper.indexOf('"${#route_recovery_stages[@]}" -eq 0', stageList);
    const durationGate = indexOf(wrapper, 'rollback_elapsed_ms <= 30000');
    const evidence = wrapper.indexOf('> "$rollback_write_log"', durationGate);
    expect(inject).toBeLessThan(candidateWrite);
    expect(launchDiagnostic).toBeLessThan(deployCommand);
    expect(actualReload).toBeLessThan(candidateWrite);
    expect(actualReload).toBeLessThan(candidateRouteVerify);
    expect(candidateRouteVerify).toBeLessThan(candidateWrite);
    expect(candidateWrite).toBeLessThan(failureTimestamp);
    expect(failureTimestamp).toBeLessThan(rollbackAttempt);
    expect(rollbackAttempt).toBeLessThan(parentRouteFile);
    expect(parentRouteFile).toBeLessThan(parentLoadedRoute);
    expect(parentLoadedRoute).toBeLessThan(parentIdentity);
    expect(parentIdentity).toBeLessThan(routeMarkerPath);
    expect(routeMarkerPath).toBeLessThan(activeRead);
    expect(activeRead).toBeLessThan(readback);
    expect(readback).toBeLessThan(cancelSession);
    expect(cancelSession).toBeLessThan(cancelConfirmed);
    expect(cancelConfirmed).toBeLessThan(reconcile);
    expect(readback).toBeLessThan(reconcile);
    expect(reconcile).toBeLessThan(reconciledParentRoute);
    expect(reconciledParentRoute).toBeLessThan(nullglob);
    expect(nullglob).toBeLessThan(stageList);
    expect(stageList).toBeLessThan(clearedRecoveryEvidence);
    expect(stageList).toBeLessThan(noStageFiles);
    expect(wrapper).not.toContain('ambiguous Caddy rollback did not retain its unresolved-route marker');
    expect(clearedRecoveryEvidence).toBeLessThan(durationGate);
    expect(noStageFiles).toBeLessThan(durationGate);
    expect(activeRead).toBeLessThan(durationGate);
    expect(evidence).toBeGreaterThan(durationGate);
    expect(wrapper).toContain('exit 42');
    expect(wrapper).toContain('exec "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@"');
    expect(wrapper).toContain('BODYCAST_EXPECTED_ROLLBACK_SESSION_ID="$session_id"');
    expect(wrapper).toContain('result.session.status !== "CANCELLED"');
    expect(wrapper).toContain("rollback-write-results.tsv");
    expect(wrapper).toContain("candidate-start-failure.tsv");
    expect(wrapper).toContain("database-readiness-failure.tsv");
    expect(wrapper).toContain("interrupted-cutover.tsv");
    expect(wrapper).toContain('tail -n 40 "$REHEARSAL_ROOT/cutover-rollback.log"');
    expect(wrapper).toContain('docker-shim-call\\tinjection_enabled=%s\\targv_matches=%s\\tmarker_exists=%s');
    expect(wrapper).toContain('injection-marker-created');
    expect(wrapper).toContain('tail -n 40 "$cutover_docker_shim_diagnostic" >&2 || true');
    expect(workflow).toContain('"rollback-write-results.tsv"');
    expect(workflow).toContain('"candidate-start-failure.tsv"');
    expect(workflow).toContain('"database-readiness-failure.tsv"');
    expect(workflow).toContain('"interrupted-cutover.tsv"');
    expect(workflow).toContain('"readiness-rollback.tsv"');
    expect(workflow).toContain('summary.get("readinessRollback") != expected_readiness[0]');
    expect(wrapper).toContain("evidence_files+=(deployment-windows.tsv rollback-write-results.tsv readiness-rollback.tsv");
    expect(wrapper).toContain('if readiness_rows != [expected_readiness]:');
    expect(workflow).toContain('int(rollback_rows[0][7]) > 30000');
  });

  it("proves real HealthSync and Training queue work completes on the exact candidate worker sidecar", () => {
    const prepareStart = indexOf(wrapper, "prepare_worker_handoff_work() {");
    const prepareEnd = wrapper.indexOf("\n}\n", prepareStart);
    const forwardStart = indexOf(wrapper, "worker_handoff_shim_dir=");
    const forwardAttempt = indexOf(wrapper, 'run_attempt forward 5 <&0 & worker_handoff_pid=$!');
    const workerWait = indexOf(wrapper, '[[ "$worker_handoff_injection_seen" == true ]]');
    const queuePrepare = indexOf(wrapper, "prepare_worker_handoff_work\n", workerWait);
    const sidecarRelease = indexOf(wrapper, 'touch "$worker_handoff_ready"', queuePrepare);
    const queueComplete = indexOf(wrapper, 'worker_queue_complete=true', sidecarRelease);
    const reverse = indexOf(wrapper, "run_attempt reverse 6");
    const cleanup = readFileSync(resolve("scripts/deploy-rehearsal/cleanup.sh"), "utf8").replace(/\r\n/g, "\n");
    const validatorStart = indexOf(wrapper, 'with open(worker_handoff_path, encoding="utf-8")');
    const validatorEnd = indexOf(wrapper, 'print(f"REHEARSAL_COMPATIBLE_ROLLBACK=');
    const validator = wrapper.slice(validatorStart, validatorEnd);
    expect(prepareEnd).toBeGreaterThan(prepareStart);
    const prepare = wrapper.slice(prepareStart, prepareEnd);
    expect(prepare).toContain('/api/v1/health/sync');
    expect(prepare).toContain('Array.from({ length: 31 }');
    expect(prepare).toContain('averageWalkingSpeedKmh: 5');
    expect(prepare).toContain('bodyFatPercent: index >= 24');
    expect(prepare).toContain('/api/v1/training/sessions/$session_id/finish');
    expect(prepare).toContain(`printf '{"catalogId":%s,"plannedSets":0,"resistanceType":"EXTERNAL_WEIGHT"}' "$catalog_id"`);
    expect(prepare).toContain('SET "dueAt" = clock_timestamp(), "nextAttemptAt" = clock_timestamp()');
    expect(prepare).toContain('requestedGeneration" > "completedGeneration"');
    expect(prepare).not.toContain('--header "x-api-key: $api_key"');
    expect(prepare).toContain('--config "$key_curl_config"');
    expect(prepare).toContain('chmod 600 "$key_response_file"');
    expect(prepare).toContain('[[ "$queue_state" =~ ^[1-9][0-9]*\\|0\\|t\\|t\\|[1-9][0-9]*\\|0\\|t\\|t$ ]]');

    expect(forwardStart).toBeGreaterThan(prepareEnd);
    expect(forwardAttempt).toBeGreaterThan(forwardStart);
    expect(wrapper).toContain('"--profile worker up -d --no-deps --no-build --force-recreate app-worker"*');
    expect(wrapper).not.toContain("}}|{{range .Config.Env}}");
    expect(wrapper).toContain('worker_disabled=');
    expect(wrapper).toContain('&& "$worker_disabled" == 0');
    expect(wrapper).toContain("attempt == 1 || attempt % 15 == 0");
    expect(wrapper).toContain("REHEARSAL_WORKER_QUEUE_PROGRESS health=%s/%s training=%s/%s");
    expect(workflow).toContain("-o ServerAliveInterval=30 -o ServerAliveCountMax=6");
    expect(wrapper).toContain('[[ "$(bodycast_serving_upstream_from_route_file)" == bodycast-app-candidate ]] \\\n  && bodycast_verify_exact_serving_route bodycast-app-candidate \\\n  || fail "worker queue fixtures were requested before the exact candidate route was published"');
    expect(wrapper).toContain('[[ "$app_worker_flag" == 1 ]] || fail');
    expect(queuePrepare).toBeGreaterThan(workerWait);
    expect(sidecarRelease).toBeGreaterThan(queuePrepare);
    expect(queueComplete).toBeGreaterThan(sidecarRelease);
    for (const event of [
      '"health_sync_refresh_worker_started"',
      '"health_sync_refresh_worker_completed"',
      '"training_refresh_worker_started"',
      '"training_refresh_worker_completed"',
    ]) expect(wrapper).toContain(event);
    expect(wrapper).toContain('[[ "$persisted_sources" == "1|1|1" ]]');
    expect(reverse).toBeGreaterThan(queueComplete);
    expect(cleanup).toContain("worker-handoff) evidence_files+=(deployment-windows.tsv worker-handoff.tsv)");
    expect(cleanup).toContain("migration) evidence_files+=(populated-migration.tsv)");
    expect(workflow).toContain('"interrupted-cutover.tsv", "populated-migration.tsv"');
    expect(validator).toContain('len(worker_rows) != 6');
    expect(validator).toContain('len(worker_rows[-1]) != 13');
    expect(validator).toContain('worker_rows[0][5] != f"{worker_rows[-1][2]}|0|t|t|{worker_rows[-1][3]}|0|t|t"');
    expect(validator).toContain('worker_rows[-1][7:9] != ["t", "t"]');
    expect(validator).toContain('worker_rows[-1][10:12] != ["t", "t"]');
    expect(validator).toContain('expected_worker_events');
    expect(validator).toContain('worker_rows[1][3] != worker_rows[2][3]');
    expect(validator).toContain('worker_rows[0][5].split("|")[4]');
    expect(workflow).toContain('worker_handoff[0][5].split("|")[4]');
    expect(workflow).toContain('worker_handoff[1][3] != worker_handoff[2][3]');
    expect(workflow).toContain('worker_summary.get("trainingGeneration") != int(worker_handoff[-1][3])');
    expect(wrapper).toContain('healthStartAttempts.has(row.attempt)');
    expect(wrapper).toContain('trainingStartAttempts.has(row.attempt)');
    expect(wrapper).toContain('writeFileSync(process.argv[5]');
    expect(wrapper).toContain('h.\\"leaseToken\\" IS NULL, h.\\"leaseUntil\\" IS NULL');
    expect(wrapper).toContain('t.\\"leaseToken\\" IS NULL, t.\\"leaseUntil\\" IS NULL');
    const failureDiagnostic = indexOf(wrapper, "REHEARSAL_TRAINING_REFRESH_DIAGNOSTIC");
    const workerTimeout = indexOf(wrapper, 'fail "candidate sidecar did not complete both durable refresh generations within 10 minutes"');
    expect(failureDiagnostic).toBeLessThan(workerTimeout);
    expect(wrapper).toContain('COALESCE(\\"lastProgressStage\\", \'\'), COALESCE(\\"lastErrorType\\", \'\')');
    expect(wrapper).toContain('"training_refresh_worker_failed"');
    expect(wrapper).toContain('"training_refresh_worker_poll_failed"');
    expect(wrapper).toContain('"errorCode", "errorFrame"');
    expect(wrapper).toContain('"transactionFailureKind", "transactionTimeoutMs", "transactionElapsedMs"');
    expect(workflow).toContain('worker_handoff[1][3] != worker_handoff[2][3]');
    expect(workflow).toContain('len(worker_handoff[-1]) != 13');
    expect(workflow).toContain('worker_handoff[-1][9] != worker_handoff[-1][3]');
    expect(workflow).toContain('worker_handoff[-1][12] != "1|1|1"');
  });

  it("proves one authenticated session survives both slot rotations and sign-out", () => {
    const seed = indexOf(entrypoint, 'auth_user_id="$(python3 -c');
    const callback = indexOf(entrypoint, '"https://localhost:$https_port/api/auth/email-otp/verify-email"');
    const authSetupCall = indexOf(entrypoint, "setup_rehearsal_auth\n");
    const workerHandoffCall = indexOf(entrypoint, "run_worker_handoff_scenarios\n");
    const evidenceCall = indexOf(entrypoint, "finalize_rehearsal_evidence\n");
    const runtime = readFileSync(resolve("scripts/deploy-rehearsal/runtime.sh"), "utf8").replace(/\r\n/g, "\n");
    const workerHandoff = readFileSync(resolve("scripts/deploy-rehearsal/worker-handoff.sh"), "utf8").replace(/\r\n/g, "\n");
    const evidence = readFileSync(resolve("scripts/deploy-rehearsal/evidence.sh"), "utf8").replace(/\r\n/g, "\n");
    const baseline = indexOf(runtime, "assert_auth_session baseline present");
    const passwordSetup = indexOf(runtime, '"https://localhost:$https_port/api/registration/password-setup"');
    const login = indexOf(runtime, '"https://localhost:$https_port/api/account/login"');
    const forward = indexOf(workerHandoff, "assert_auth_session blue-to-green present");
    const reverse = indexOf(workerHandoff, "assert_auth_session green-to-blue present");
    const signOut = indexOf(evidence, '"https://localhost:$https_port/api/auth/sign-out"');
    const signedOut = indexOf(evidence, "assert_auth_session after-sign-out absent");
    const evidenceValidation = indexOf(evidence, 'with open(auth_path, encoding="utf-8")');

    expect(seed).toBeLessThan(callback);
    expect(callback).toBeLessThan(authSetupCall);
    expect(authSetupCall).toBeLessThan(workerHandoffCall);
    expect(workerHandoffCall).toBeLessThan(evidenceCall);
    expect(baseline).toBeLessThan(passwordSetup);
    expect(passwordSetup).toBeLessThan(login);
    expect(forward).toBeLessThan(reverse);
    expect(signOut).toBeLessThan(signedOut);
    expect(signedOut).toBeLessThan(evidenceValidation);
    expect(wrapper).toContain('"https://localhost:$https_port/api/auth/get-session"');
    expect(wrapper).toContain('result?.user?.id !== userId');
    expect(wrapper).toContain('expected_auth_rows = [["callback", "200", "session-created"]');
    expect(wrapper).toContain('"baseline", "200", "user-match"');
    expect(wrapper).toContain('"password-setup", "200", "completed"');
    expect(wrapper).toContain('"login", "200", "user-match"');
    expect(wrapper).toContain('"green-to-blue", "200", "user-match"');
    expect(wrapper).toContain('"after-sign-out", "200", "null-session"');
    expect(workflow).toContain('expected_auth_rows = [["callback", "200", "session-created"]');
    expect(workflow).toContain('"password-setup", "200", "completed"');
    expect(workflow).toContain('summary.get("authSessionPhases") != [row[0] for row in expected_auth_rows]');
    expect(wrapper).toContain('printf \'%s\' "$auth_fixture" | docker exec -i bodycast-app-prod');
    expect(wrapper).not.toContain('BODYCAST_REHEARSAL_USER_PASSWORD=$auth_password');
    expect(wrapper).toContain('printf \'%s\' "$auth_login_body"');
    expect(wrapper).toContain('printf \'%s\' "$auth_password_setup_body"');
    expect(wrapper).toContain('--write-out \'%{http_code}\' --cookie "$auth_cookie_jar" --cookie-jar "$auth_cookie_jar"');
  });

  it("accepts complete migration evidence and rejects an invalid controlled-failure sentinel", () => {
    const validator = workflowRunner.match(/python3 - "\$EVIDENCE_ARCHIVE"[\s\S]*?<<'PY'\r?\n([\s\S]*?)\r?\nPY/)?.[1];
    const hostValidator = readFileSync(resolve("scripts/deploy-rehearsal/evidence.sh"), "utf8")
      .match(/python3 - "\$REHEARSAL_SCENARIO"[\s\S]*?<<'PY'\r?\n([\s\S]*?)\r?\nPY/)?.[1];
    expect(validator).toBeDefined();
    expect(hostValidator).toBeDefined();
    const python = process.platform === "win32" ? "python" : "python3";
    const source = [
      "import hashlib, json, pathlib, sys, tarfile, tempfile",
      `validator = ${JSON.stringify(validator)}`,
      `host_validator = ${JSON.stringify(hostValidator)}`,
      'candidate = "a" * 40; base = "b" * 40',
      'auth = [["callback", "200", "session-created"], ["baseline", "200", "user-match"], ["password-setup", "200", "completed"], ["login", "200", "user-match"], ["sign-out", "200", "accepted"], ["after-sign-out", "200", "null-session"]]',
      'files = {"continuous-probes.jsonl": json.dumps({"status":"200","observed_at_epoch_ms":1000})+"\\n", "concurrent-writes.jsonl": json.dumps({"committed_at_epoch_ms":1001})+"\\n", "healthcheck-ledger.tsv":"write\\t1001\\n", "runtime-telemetry.jsonl":json.dumps({"sample":1})+"\\n", "auth-session-results.tsv":"\\n".join("\\t".join(row) for row in auth)+"\\n", "populated-migration.tsv": "\\n".join([f"candidate_sha\\t{candidate}", f"base_sha\\t{base}", "baseline_through\\t20261122140000_session_load_assessment", "raw_provenance_before_sha256\\t"+"c"*64, "raw_provenance_after_sha256\\t"+"c"*64, "encrypted_backup_restore\\tverified", "controlled_failure\\t20261128120000_scope_v7_source_invalidation_by_profile\\tblocked_pid:42\\tpartial_ddl_absent_verified:true", "v7_profile_invalidation\\tverified for profiles 1,2,3", "forward_recovery\\tverified", "previous_app_after_migration\\thealthy"])+"\\n"}',
      'fixture=files',
      'def run_host(root):',
      '    paths=[root/name for name in ["continuous-probes.jsonl", "concurrent-writes.jsonl", "healthcheck-ledger.tsv", "runtime-telemetry.jsonl", "auth-session-results.tsv"]]',
      '    sys.argv=["host-validator", "migration", *map(str, paths), *[str(root/"unused.tsv")]*5, str(root/"populated-migration.tsv"), str(root/"summary.json"), candidate, base]',
      '    try: exec(compile(host_validator, "evidence.sh", "exec"), globals()); return ""',
      '    except SystemExit as error: return "" if error.code == 0 else str(error)',
      'def run_runner(root):',
      '    archive, dest = root/"evidence.tar.gz", root/"validated"; dest.mkdir(exist_ok=True)',
      '    with tarfile.open(archive, "w:gz") as bundle:',
      '        for name, value in fixture.items():',
      '            path=root/name; path.write_bytes(value.encode()); bundle.add(path, arcname=name)',
      '        bundle.add(root/"summary.json", arcname="summary.json")',
      '    sys.argv=["validator", str(archive), str(dest), candidate, base, "migration"]',
      '    try: exec(compile(validator, "workflow-runner.sh", "exec"), globals()); return ""',
      '    except SystemExit as error: return "" if error.code == 0 else str(error)',
      'with tempfile.TemporaryDirectory() as directory:',
      '    root=pathlib.Path(directory)',
      '    for name,value in fixture.items(): (root/name).write_bytes(value.encode())',
      '    failure=run_host(root); assert not failure, failure',
      '    failure=run_runner(root); assert not failure, failure',
      '    fixture["populated-migration.tsv"] = fixture["populated-migration.tsv"].replace("partial_ddl_absent_verified:true", "partial_ddl_absent_verified:false")',
      '    (root/"populated-migration.tsv").write_bytes(fixture["populated-migration.tsv"].encode())',
      '    failure=run_host(root); assert "controlled_failure" in failure, failure',
      '    summary=json.loads((root/"summary.json").read_text()); summary["evidenceSha256"]["populated-migration.tsv"]=hashlib.sha256(fixture["populated-migration.tsv"].encode()).hexdigest(); (root/"summary.json").write_bytes((json.dumps(summary)+"\\n").encode())',
      '    failure=run_runner(root); assert "controlled_failure" in failure, failure',
    ].join("\n");
    const directory = mkdtempSync(join(tmpdir(), "bodycast-migration-evidence-"));
    try {
      const script = join(directory, "validate.py");
      writeFileSync(script, source);
      const result = spawnSync(python, [script], { encoding: "utf8" });
      expect(result.status, result.stderr || result.error).toBe(0);
      expect(result.stdout).toContain("REHEARSAL_SCENARIO_EVIDENCE=verified scenario:migration candidate_sha:");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires durable concurrent writes and validates timestamped HTTPS probes with bounded gaps", () => {
    expect(wrapper).toContain('INSERT INTO \\"HealthCheck\\" DEFAULT VALUES');
    expect(wrapper).toContain('printf \'{"committed_at_epoch_ms":%s}\\n\'');
    expect(wrapper).toContain("write_loop & writer_pid=$!");
    expect(wrapper).toContain('wait "$writer_pid" || fail');
    expect(wrapper).toContain('[[ ! -e "$writer_failed" ]] || fail');
    expect(wrapper).toContain('len(writes) != int(database_count)');
    expect(wrapper).toContain('probe_digest="$(sha256sum "$probe_log" | awk \'{print $1}\')"');
    expect(wrapper).toContain('write_log_digest="$(sha256sum "$writer_log" | awk \'{print $1}\')"');
    expect(wrapper).toContain('if not count:');
    expect(wrapper).toContain('raise SystemExit(f"No durable concurrent write was observed during {phase}.")');
    expect(wrapper).toContain('REHEARSAL_CONCURRENT_WRITES=count:{database_count} db_sha256:{write_digest} log_sha256:{write_log_digest} phase_windows:2/2');
    expect(wrapper).toContain('REHEARSAL_PROBE_EVIDENCE=sha256:{probe_digest}');

    expect(wrapper).toContain('observed_at="$(date -u +%s%3N)"');
    expect(wrapper).toContain('"observed_at_epoch_ms":%s');
    expect(wrapper).toContain("sleep 1");
    expect(wrapper).toContain('probe_loop & probe_pid=$!');
    expect(wrapper).toContain('if len(rows) < 10:');
    expect(wrapper).toContain('if any(row.get("status") != "200" for row in rows):');

    const fullValidatorStart = indexOf(wrapper, "validate_full_rehearsal_evidence() {");
    const validatorStart = indexOf(wrapper.slice(fullValidatorStart), 'python3 - "$probe_log"') + fullValidatorStart;
    const validatorEnd = wrapper.indexOf("\nPY\n", validatorStart);
    expect(validatorEnd, "missing inline rehearsal evidence validator").toBeGreaterThan(validatorStart);
    const validator = wrapper.slice(validatorStart, validatorEnd);
    expect(validator).toContain('row["observed_at_epoch_ms"]');
    expect(validator).toContain("not isinstance(timestamp, int) or isinstance(timestamp, bool)");
    expect(validator).toContain("probe_timestamps");
    expect(validator).toContain("right <= left");
    expect(validator).toContain("zip(probe_timestamps, probe_timestamps[1:])");
    expect(validator).toContain("max_gap_ms");
    expect(validator).toContain("if max_gap_ms > 10000:");
    expect(validator).toContain("max((right - left for left, right in zip(probe_timestamps, probe_timestamps[1:])), default=0)");
    expect(validator).not.toContain("int((right - left) * 1000)");
    expect(validator).toContain('raise SystemExit("Continuous HTTPS probe cadence exceeded the 10-second tolerance.")');
    expect(validator).toContain('row.get("status") != "200"');
    expect(validator).toContain('expected_phases = ["blue-to-green", "green-to-blue"]');
    expect(validator).toContain("if [window[0] for window in windows] != expected_phases:");
    expect(validator).toContain("raise SystemExit");
    expect(indexOf(wrapper, "REHEARSAL_RESULT=PASS")).toBeGreaterThan(validatorEnd);
  });

  it("accepts exactly 10,000 ms and rejects a 10,001 ms probe gap", () => {
    const fullValidatorStart = indexOf(wrapper, "validate_full_rehearsal_evidence() {");
    const validatorStart = indexOf(wrapper.slice(fullValidatorStart), 'python3 - "$probe_log"') + fullValidatorStart;
    const validatorEnd = wrapper.indexOf("\nPY\n", validatorStart);
    const validator = wrapper.slice(validatorStart, validatorEnd);
    const gapExpression = validator.match(/^max_gap_ms = (.+)$/m)?.[1];
    expect(gapExpression).toBeDefined();

    const python = process.platform === "win32" ? "python" : "python3";
    const result = spawnSync(python, ["-c", [
      "cases = ([1795900000000, 1795900010000], [1795900000000, 1795900010001])",
      `for probe_timestamps in cases: print(${gapExpression})`,
    ].join("\n")], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const [atLimit, overLimit] = result.stdout.trim().split(/\s+/).map(Number);
    expect(atLimit).toBe(10000);
    expect(overLimit).toBe(10001);
    expect(atLimit <= 10000).toBe(true);
    expect(overLimit <= 10000).toBe(false);
  });

  it("archives raw cycle evidence and timestamped runtime/database telemetry for audit", () => {
    for (const name of [
      "continuous-probes.jsonl",
      "concurrent-writes.jsonl",
      "deployment-windows.tsv",
      "healthcheck-ledger.tsv",
      "runtime-telemetry.jsonl",
      "auth-session-results.tsv",
      "worker-handoff.tsv",
      "summary.json",
    ]) {
      expect(wrapper).toContain(name);
    }
    expect(runbook).toContain("worker-handoff.tsv");
    expect(wrapper).toContain('EVIDENCE_ARCHIVE="$HOME_REAL/.cache/bodycast-rehearsal/evidence-');
    expect(workflow).toContain('EVIDENCE_ARCHIVE="$RUNNER_TEMP/rehearsal-evidence.tar.gz"');
    expect(workflow).toContain("REHEARSAL_EVIDENCE_ARCHIVE_BEGIN");
    expect(workflow).toContain("REHEARSAL_EVIDENCE_ARCHIVE_END");
    expect(wrapper).toContain("sha256sum");

    expect(wrapper).toContain("docker stats");
    expect(wrapper).toContain("docker ps --all --format '{{.Names}}'");
    expect(wrapper).toContain("MemAvailable");
    expect(wrapper).toContain("df -Pk");
    expect(wrapper).toContain("nproc");
    expect(wrapper).toContain("/proc/loadavg");
    expect(wrapper).toContain("/proc/diskstats");
    expect(wrapper).toContain('"oom_kill"');
    expect(wrapper).toContain("systemctl --system list-units --type=service");
    expect(wrapper).toContain("pg_database_size");
    expect(wrapper).toContain("pg_stat_activity");
    expect(wrapper).toContain("current_setting(\\$\\$max_connections\\$\\$)");
    expect(wrapper).toContain('count(*) FROM \\"HealthCheck\\"');
    expect(wrapper).toContain("{{.State}}|{{.Status}}");
    expect(wrapper).toContain("all(len(state) == 4 and state[0] and state[1]");
    expect(wrapper).toContain('state[2] in {"created", "restarting", "running", "removing", "paused", "exited", "dead"}');
    const hostValidatorStart = indexOf(wrapper, "def valid_telemetry(row):");
    const hostValidatorEnd = indexOf(wrapper, "if not telemetry or not all(valid_telemetry(row) for row in telemetry):");
    const hostValidator = wrapper.slice(hostValidatorStart, hostValidatorEnd);
    expect(hostValidator).toContain("all(len(state) == 4 and state[0] and state[1]");
    expect(hostValidator).toContain('state[2] in {"created", "restarting", "running", "removing", "paused", "exited", "dead"}');
    expect(hostValidator).not.toContain("state[6]");

    const hostInvocation = indexOf(workflow, "Fetch exact images and invoke fixed rehearsal wrapper");
    const artifactUpload = workflow.lastIndexOf("uses: actions/upload-artifact@");
    expect(artifactUpload).toBeGreaterThanOrEqual(0);
    expect(artifactUpload).toBeGreaterThan(hostInvocation);
    expect(workflow).toContain('mv -- "$EVIDENCE_ARCHIVE" "$EVIDENCE_DIR/rehearsal-evidence.tar.gz"');
    expect(workflow.slice(artifactUpload)).toContain("bodycast-rehearsal-evidence-");
    expect(workflow.slice(artifactUpload)).toContain("if-no-files-found: error");
    expect(workflow.slice(artifactUpload)).toMatch(/retention-days:\s*\d+/);
    expect(workflow).toContain("sha256sum -c");
    expect(workflow).toContain("REHEARSAL_EVIDENCE_SHA256=");
    expect(workflow).toContain('probe_timestamps = [row["observed_at_epoch_ms"] for row in probes]');
    expect(workflow).toContain("not isinstance(timestamp, int) or isinstance(timestamp, bool)");
    expect(workflow).toContain("if any(right <= left for left, right in zip(probe_timestamps, probe_timestamps[1:])):");
    expect(workflow).toContain("raw_max_gap_ms = max((right - left for left, right in zip(probe_timestamps, probe_timestamps[1:])), default=0)");
    expect(workflow).toContain("raw_max_gap_ms > 10000");
    expect(workflow).toContain('summary.get("probeMaxGapMs") != raw_max_gap_ms');
    expect(workflow).toContain("len(state) != 4");
    expect(workflow).toContain('row.get("status") != "200"');
    expect(workflow).toContain('len(database_stats) != 4');
    expect(workflow).toContain('row["host_oom_kills"] < 0');
    expect(workflow).toContain('row["systemd_services"]');
    expect(workflow).toContain("REHEARSAL_EVIDENCE_ARCHIVE_BEGIN");
    expect(workflow).toContain("REHEARSAL_EVIDENCE_ARCHIVE_END");
  });
});
