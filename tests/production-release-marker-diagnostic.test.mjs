import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  capturePreviousAppProvenance,
  serializePreviousAppProvenance,
} from "../scripts/production-previous-app-provenance.mjs";
import { parseSchemaDeployMarker } from "../scripts/production-schema-deploy-handoff.mjs";
import { summarizeProductionReleaseMarkers } from "../scripts/production-release-marker-diagnostic.mjs";

const originSha = "7".repeat(40);
const deploySha = "8".repeat(40);
const authorizationId = "training-context-authorization";
const directories = [];
const report = {
  identity: { database: "bodycast", databaseOid: 16384, clusterSystemIdentifier: "7419276301947620311",
    role: "bodycast", serverVersion: "17.5", serverAddress: "172.20.0.2", serverPort: 5432 },
  migrations: [{ name: "baseline", checksum: "b".repeat(64), startedAt: "2026-10-01T00:00:00.000Z",
    finishedAt: "2026-10-01T00:01:00.000Z", rolledBackAt: null, logsFingerprint: "c".repeat(32) }],
  objects: [{ name: "Profile", present: true, kind: "table", signature: "typed baseline schema" }],
  logicalDataFingerprint: "9".repeat(64),
  programlessSessionCount: 0,
};

function v2Marker() {
  return [
    "schemaVersion=2",
    "manifestId=training-session-context-v1",
    `releaseSha=${originSha}`,
    "state=schema-applied",
    "workflowRunId=40123456792",
    "workflowRunAttempt=1",
    `authorizationId=${authorizationId}`,
    `lineageDigest=${"d".repeat(64)}`,
    "spawnState=started",
    "",
  ].join("\n");
}

function v3Marker({ deploy, sourceDigest, state = "app-ready" }) {
  return [
    "schemaVersion=3",
    "manifestId=training-session-context-v1",
    `migrationOriginSha=${originSha}`,
    `deploySha=${deploy}`,
    `state=${state}`,
    "workflowRunId=40123456792",
    "workflowRunAttempt=1",
    `authorizationId=${authorizationId}`,
    `lineageDigest=${"d".repeat(64)}`,
    "spawnState=started",
    `sourceMarkerDigest=${sourceDigest}`,
    `compatibilityDigest=${"c".repeat(64)}`,
    "",
  ].join("\n");
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "bodycast-release-marker-diagnostic-"));
  directories.push(root);
  execFileSync("git", ["init", "--quiet", root]);
  const gitDirectory = execFileSync("git", ["-C", root, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim();
  const markerDirectory = path.join(gitDirectory, "bodycast-production-release-marker");
  await mkdir(markerDirectory, { recursive: true });
  const backup = v2Marker();
  const sourceMarkerDigest = parseSchemaDeployMarker(backup).digest;
  const marker = [
    "schemaVersion=3",
    "manifestId=training-session-context-v1",
    `migrationOriginSha=${originSha}`,
    `deploySha=${deploySha}`,
    "state=app-ready",
    "workflowRunId=40123456792",
    "workflowRunAttempt=1",
    `authorizationId=${authorizationId}`,
    `lineageDigest=${"d".repeat(64)}`,
    "spawnState=started",
    `sourceMarkerDigest=${sourceMarkerDigest}`,
    `compatibilityDigest=${"c".repeat(64)}`,
    "",
  ].join("\n");
  const capture = capturePreviousAppProvenance({
    container: {
      Id: "a".repeat(64), Image: `sha256:${"b".repeat(64)}`,
      Config: { Labels: {}, Env: ["NODE_ENV=production"], Entrypoint: ["node"], Cmd: ["server.js"],
        User: "node", WorkingDir: "/app", Healthcheck: { Test: ["CMD", "true"] }, ExposedPorts: { "3000/tcp": {} } },
      HostConfig: { Binds: [], Mounts: [], PortBindings: {}, RestartPolicy: { Name: "unless-stopped" } },
      Mounts: [], NetworkSettings: { Networks: { "bodycast-backend-prod": {} } }, State: { Health: { Status: "healthy" } },
    },
    databaseReport: report,
    targetSha: originSha,
  });
  await writeFile(path.join(gitDirectory, "bodycast-production-pre-ddl-release"), serializePreviousAppProvenance(capture));
  await writeFile(path.join(markerDirectory, "marker"), marker);
  await writeFile(path.join(markerDirectory, "marker.blue-green-backup.fixture"), backup);
  return { gitDirectory, markerDirectory, markerDirectoryPath: markerDirectory, repositoryRoot: root };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("sanitized production release marker diagnostic", () => {
  it("reports exact capture and V2-to-V3 witness counts without exposing provenance fields", async () => {
    const input = await fixture();
    const summary = summarizeProductionReleaseMarkers(input);
    expect(summary).toMatchObject({
      release_marker_diagnostic_status: "available",
      release_marker_version: "3",
      release_marker_manifest: "training-session-context-v1",
      release_marker_state: "app-ready",
      release_marker_schema_origin_sha: originSha,
      release_marker_deploy_sha: deploySha,
      release_marker_compatibility_digest_valid: "yes",
      pre_ddl_capture_status: "valid",
      pre_ddl_capture_target_sha: originSha,
      release_marker_backup_count: "1",
      release_marker_backup_capture_sha_matches: "1",
      release_marker_backup_provenance_matches: "1",
      release_marker_backup_source_digest_matches: "1",
      release_marker_backup_lineage_matches: "1",
      release_marker_backup_full_witness_matches: "1",
      release_marker_capture_backup_manifest_matches: "1",
      release_marker_capture_backup_state_matches: "1",
      release_marker_capture_backup_provenance_matches: "1",
      release_marker_capture_backup_source_digest_matches: "1",
      release_marker_capture_backup_lineage_matches: "1",
      release_marker_capture_source_chain_matches: "1",
    });
    expect(JSON.stringify(summary)).not.toContain(authorizationId);
    expect(JSON.stringify(summary)).not.toContain("previousContainerId");
  });

  it("recognizes a verified two-hop V3 source chain rooted at the pre-DDL capture", async () => {
    const input = await fixture();
    const markerPath = path.join(input.markerDirectoryPath, "marker");
    const captureBackupPath = path.join(input.markerDirectoryPath, "marker.blue-green-backup.capture");
    const sourceBackupPath = path.join(input.markerDirectoryPath, "marker.blue-green-backup.source");
    const captureBackup = v3Marker({ deploy: originSha, sourceDigest: "a".repeat(64), state: "schema-applied" });
    const captureBackupDigest = parseSchemaDeployMarker(captureBackup).digest;
    const sourceBackup = v3Marker({ deploy: "9".repeat(40), sourceDigest: captureBackupDigest });
    const sourceBackupDigest = parseSchemaDeployMarker(sourceBackup).digest;
    const currentMarker = v3Marker({ deploy: deploySha, sourceDigest: sourceBackupDigest });

    await writeFile(captureBackupPath, captureBackup);
    await writeFile(sourceBackupPath, sourceBackup);
    await writeFile(markerPath, currentMarker);

    const summary = summarizeProductionReleaseMarkers(input);
    expect(summary.release_marker_capture_source_chain_matches).toBe("1");
    expect(summary.release_marker_backup_full_witness_matches).toBe("0");

    const malformedSourceBackup = sourceBackup.replace(`deploySha=${"9".repeat(40)}`, "deploySha=invalid");
    const malformedSourceDigest = parseSchemaDeployMarker(malformedSourceBackup).digest;
    await writeFile(sourceBackupPath, malformedSourceBackup);
    await writeFile(markerPath, currentMarker.replace(sourceBackupDigest, malformedSourceDigest));
    expect(summarizeProductionReleaseMarkers(input).release_marker_capture_source_chain_matches).toBe("0");

    await writeFile(sourceBackupPath, sourceBackup);
    await writeFile(markerPath, currentMarker.replace(sourceBackupDigest, "e".repeat(64)));
    expect(summarizeProductionReleaseMarkers(input).release_marker_capture_source_chain_matches).toBe("0");
  });

  it("reports a source digest mismatch as zero full witness matches", async () => {
    const input = await fixture();
    const markerPath = path.join(input.markerDirectoryPath, "marker");
    const marker = await readFile(markerPath, "utf8");
    await writeFile(markerPath, marker.replace(/sourceMarkerDigest=[a-f0-9]{64}/, `sourceMarkerDigest=${"e".repeat(64)}`));
    const summary = summarizeProductionReleaseMarkers(input);
    expect(summary.release_marker_backup_source_digest_matches).toBe("0");
    expect(summary.release_marker_capture_backup_source_digest_matches).toBe("0");
    expect(summary.release_marker_backup_full_witness_matches).toBe("0");
  });

  it("replaces unrecognized manifest and state values before emitting diagnostics", async () => {
    const input = await fixture();
    const markerPath = path.join(input.markerDirectoryPath, "marker");
    const marker = await readFile(markerPath, "utf8");
    await writeFile(markerPath, marker
      .replace("manifestId=training-session-context-v1", "manifestId=api-key-secret-value")
      .replace("state=app-ready", "state=owner-token-secret-value"));
    const summary = summarizeProductionReleaseMarkers(input);
    expect(summary.release_marker_manifest).toBe("unrecognized");
    expect(summary.release_marker_state).toBe("unrecognized");
    expect(JSON.stringify(summary)).not.toContain("api-key-secret-value");
    expect(JSON.stringify(summary)).not.toContain("owner-token-secret-value");
  });

  it("uses the explicit checkout root when launched from the remote shell's home directory", async () => {
    const input = await fixture();
    const output = execFileSync(process.execPath, [path.join(process.cwd(), "scripts/production-release-marker-diagnostic.mjs")], {
      cwd: os.tmpdir(),
      encoding: "utf8",
      env: { ...process.env, BODYCAST_DIAGNOSTIC_REPO_ROOT: input.repositoryRoot },
    });
    expect(output).toContain("release_marker_diagnostic_status=available\n");
    expect(output).toContain("release_marker_backup_full_witness_matches=1\n");
    expect(output).not.toContain(authorizationId);
  });
});
