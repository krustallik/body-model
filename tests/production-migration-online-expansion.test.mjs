import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  canonicalSha256,
  createAuthorizationEnvelope,
  createClaimsFromPreflight,
  INBODY_ONLINE_EXPANSION_MANIFEST,
  INBODY_ONLINE_EXPANSION_MIGRATIONS,
  INBODY_ONLINE_EXPANSION_MODE,
  verifyAuthorizationEnvelope,
} from "../scripts/production-migration-authorization.mjs";
import { createPreflightEvidence } from "../scripts/production-migration-evidence.mjs";
import { verifyFinalGuardReceipt } from "../scripts/production-migration-final-guard.mjs";
import { createSignedAuthorization } from "../scripts/production-migration-sign.mjs";
import { PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT } from "../scripts/production-writer-drain.mjs";

const now = Date.parse("2026-12-07T12:00:00.000Z");
const digest = (char) => char.repeat(64);
const sha = (char) => char.repeat(40);
const migrationNames = [
  "20261128120000_scope_v7_source_invalidation_by_profile",
  "20261129120000_backfill_v7_profile_invalidation",
  "20261202120000_manual_model_recalculation_generation",
  "20261202130000_health_sync_preferences",
  "20261203120000_manual_retrospective_training_date",
  "20261203140000_body_composition_reference_measurement",
  "20261204100000_allow_unquantified_body_composition_reference",
  "20261205120000_add_knee_friendly_training_exercises",
];
const headroom = {
  contract: "bodycast-auth-migration-pre-maintenance-headroom-v1",
  databaseBytes: 100, databaseFilesystemFreeBytes: 300, dockerFilesystemFreeBytes: 300,
  priorAppImageBytes: 100, runnerTemporaryFilesystemFreeBytes: 300, runnerDockerFilesystemFreeBytes: 300,
  sharedFilesystem: true, runnerTemporaryAndDockerSharedFilesystem: true,
  requiredDatabaseFreeBytes: 300, requiredDockerFreeBytes: 300, requiredRunnerFreeBytes: 300,
  requiredRunnerDockerFreeBytes: 300,
};
const provenance = {
  schemaVersion: 2, provenanceKind: "release-sha-v1", recordDigest: digest("1"), previousSha: sha("2"),
  previousImageId: `sha256:${digest("3")}`, previousContainerId: digest("4"), previousHealth: "healthy",
  previousRuntimeConfigDigest: digest("5"),
};
function topology(observedAt) {
  return {
    schemaVersion: 1, contract: PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT, ready: true, blockers: [], observedAt,
    app: { state: "running", health: "healthy", containerId: provenance.previousContainerId,
      imageId: provenance.previousImageId, releaseSha: provenance.previousSha, role: "serving" },
    database: { containerId: digest("6"), name: "bodycast" },
    routeFile: { verified: true, servingResponse: true, maintenanceResponse: false, containsReverseProxy: true,
      sha256: digest("7") },
    caddy: { name: "bodycast-caddy", state: "running", configValidated: true },
  };
}
function onlineReport(observedAt = new Date(now).toISOString()) {
  const top = topology(observedAt);
  return {
    identity: { database: "bodycast", serverAddress: "10.0.0.1/32", clusterId: "cluster-a" },
    logicalDataFingerprint: digest("8"), conflictingLocks: [], preparedTransactions: [],
    writerDrain: {
      schemaVersion: 1, observerPid: 12, observerApplicationName: "bodycast-production-preflight",
      observedAt, activeClientBackends: [{ pid: 44, applicationName: "bodycast-web", clientAddress: "10.0.0.2" }],
      topology: top,
    },
  };
}
function preflight(report = onlineReport()) {
  const migrations = migrationNames.map((name) => ({ name, finishedAt: new Date(now - 1000).toISOString(), rolledBackAt: null }));
  return {
    schemaVersion: 1, manifestId: INBODY_ONLINE_EXPANSION_MANIFEST, readyForOwnerAuthorization: true,
    readyForOnlineExpansion: true, writerDrainReady: false, preMaintenanceTopologyReady: true,
    preMaintenanceAppState: "running", previousAppProvenance: null,
    pending: [...INBODY_ONLINE_EXPANSION_MIGRATIONS], migrations,
    identity: report.identity, writerDrain: report.writerDrain,
    writerDrainDigest: canonicalSha256(report.writerDrain), preMaintenanceStorageHeadroom: headroom,
    pendingSetDigest: canonicalSha256(INBODY_ONLINE_EXPANSION_MIGRATIONS),
    logicalDataFingerprint: report.logicalDataFingerprint,
    conflictingLocks: report.conflictingLocks, preparedTransactions: report.preparedTransactions,
  };
}

describe("signed online InBody migration mode", () => {
  it("routes the explicit online mode through the CLI preflight branch", async () => {
    const source = await readFile(new URL("../scripts/production-migration-preflight.mjs", import.meta.url), "utf8");
    expect(source).toMatch(/\|\| mode === "--online-inbody-expansion" \|\| mode === "--postflight"\)/);
    expect(source).toContain("--pre-maintenance|--online-inbody-expansion|--postflight");
  });

  it("creates evidence without asserting live-to-backup fingerprint equality", () => {
    const report = onlineReport();
    const result = preflight(report);
    const evidence = createPreflightEvidence({
      rawReport: report, preflightResult: result,
      restoreResult: { verified: true, postflightReady: true, postSchemaDigest: digest("9"), logicalDataFingerprint: digest("a") },
      snapshotStartedAt: new Date(now - 5_000).toISOString(), backupBytes: Buffer.from("encrypted synthetic backup"),
      context: { workflowRunId: "101", workflowRunAttempt: 1, releaseSha: sha("b"), manifestId: result.manifestId },
      executionMode: INBODY_ONLINE_EXPANSION_MODE, now,
    });
    expect(evidence.executionMode).toBe(INBODY_ONLINE_EXPANSION_MODE);
    expect(evidence.logicalDataFingerprint).toBeNull();
    expect(evidence.previousAppProvenance).toBeNull();
    expect(evidence.writerDrainDigest).toBe(canonicalSha256(report.writerDrain));
    expect(() => createPreflightEvidence({
      rawReport: report, preflightResult: { ...result, pending: ["20261206120000_unrelated_migration"] },
      restoreResult: { verified: true, postflightReady: true, postSchemaDigest: digest("9") },
      snapshotStartedAt: new Date(now - 5_000).toISOString(), backupBytes: Buffer.from("backup"),
      context: { workflowRunId: "101", workflowRunAttempt: 1, releaseSha: sha("b"), manifestId: result.manifestId },
      executionMode: INBODY_ONLINE_EXPANSION_MODE, now,
    })).toThrow("exact ready InBody reportData expansion");
  });

  it("signs mode into the authorization and rejects mode or migration substitution", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const allowlist = { schemaVersion: 1, keys: [{ keyId: "test-key", status: "active",
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) }] };
    const pending = [...INBODY_ONLINE_EXPANSION_MIGRATIONS];
    const claims = createClaimsFromPreflight({
      repository: "krustallik/body-model", workflowId: "800", workflowPath: ".github/workflows/production-migrate.yml",
      workflowRunId: "102", workflowRunAttempt: 1, actorId: "126446430", releaseSha: sha("c"), currentMainSha: sha("c"),
      manifestId: INBODY_ONLINE_EXPANSION_MANIFEST, pendingMigrationNames: pending, preflightRunId: "101",
      preflightRunAttempt: 1, preflightRunStartedAt: new Date(now - 10_000).toISOString(),
      preflightResultDigest: digest("1"), backupArtifactId: "103", backupArtifactDigest: digest("2"),
      backupSnapshotAt: new Date(now - 5_000).toISOString(), restoreResultDigest: digest("3"),
      productionIdentityDigest: digest("4"), writerDrainDigest: digest("5"), writerTopologyDigest: digest("6"),
      issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
      authorizationId: randomUUID(), nonce: randomUUID(), executionMode: INBODY_ONLINE_EXPANSION_MODE,
    });
    const envelope = createAuthorizationEnvelope(claims, {
      keyId: "test-key", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }), allowlist,
    });
    const verified = verifyAuthorizationEnvelope(envelope, {
      allowlist, now,
      live: { ...claims, currentMainSha: sha("c"), pendingMigrationNames: pending },
    });
    expect(verified.payload.executionMode).toBe(INBODY_ONLINE_EXPANSION_MODE);
    expect(() => createAuthorizationEnvelope({ ...claims, pendingMigrationNames: ["20261206120000_other"] }, {
      keyId: "test-key", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }), allowlist,
    })).toThrow("exact InBody reportData migration");
    expect(() => createAuthorizationEnvelope({ ...claims, executionMode: "maintenance" }, {
      keyId: "test-key", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }), allowlist,
    })).toThrow("exact InBody reportData migration");
  });

  it("creates a trusted signed authorization only when online mode is explicit", async () => {
    const report = onlineReport();
    const result = preflight(report);
    const restore = { verified: true, postflightReady: true, postSchemaDigest: digest("9"), logicalDataFingerprint: digest("a") };
    const releaseSha = sha("e");
    const evidence = createPreflightEvidence({ rawReport: report, preflightResult: result, restoreResult: restore,
      snapshotStartedAt: new Date(now - 5_000).toISOString(), backupBytes: Buffer.from("encrypted synthetic backup"),
      context: { workflowRunId: "101", workflowRunAttempt: 1, releaseSha, manifestId: result.manifestId },
      executionMode: INBODY_ONLINE_EXPANSION_MODE, now });
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const allowlist = { schemaVersion: 1, keys: [{ keyId: "test-key", status: "active",
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) }] };
    const run = {
      id: "101", runAttempt: 1, headSha: releaseSha, manifestId: result.manifestId,
      status: "completed", conclusion: "success", event: "workflow_dispatch", headBranch: "main",
      workflowPath: ".github/workflows/production-migration-preflight.yml", repository: "krustallik/body-model",
      displayTitle: `Preflight ${releaseSha} ${result.manifestId} online-inbody-expansion`, actorId: "126446430",
      runStartedAt: new Date(now - 10_000).toISOString(), canonicalMainSha: releaseSha,
      authorizationWorkflowId: "800", authorizationRunId: "102", authorizationRunAttempt: 1,
    };
    const artifact = { workflowRunId: "101", workflowRunAttempt: 1, headSha: releaseSha, expired: false,
      id: "103", digest: `sha256:${digest("2")}` };
    const args = { evidence, report: result, restore, run, artifact, allowlist, keyId: "test-key",
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
      confirmation: `MIGRATE_PRODUCTION:${releaseSha}:${canonicalSha256(result.pending)}`, now };
    await expect(createSignedAuthorization(args)).rejects.toThrow("execution mode is missing");
    const signed = await createSignedAuthorization({ ...args, executionMode: INBODY_ONLINE_EXPANSION_MODE });
    expect(signed.claims.executionMode).toBe(INBODY_ONLINE_EXPANSION_MODE);
    expect(signed.claims).not.toHaveProperty("snapshotDataFingerprint");
  });

  it("verifies an online final receipt without snapshot fingerprint and rejects an omitted or mismatched mode", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const allowlist = { schemaVersion: 1, keys: [{ keyId: "test-key", status: "active",
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) }] };
    const pending = [...INBODY_ONLINE_EXPANSION_MIGRATIONS];
    const claims = createClaimsFromPreflight({
      repository: "krustallik/body-model", workflowId: "800", workflowPath: ".github/workflows/production-migrate.yml",
      workflowRunId: "102", workflowRunAttempt: 1, actorId: "126446430", releaseSha: sha("d"), currentMainSha: sha("d"),
      manifestId: INBODY_ONLINE_EXPANSION_MANIFEST, pendingMigrationNames: pending, preflightRunId: "101",
      preflightRunAttempt: 1, preflightRunStartedAt: new Date(now - 10_000).toISOString(),
      preflightResultDigest: digest("1"), backupArtifactId: "103", backupArtifactDigest: digest("2"),
      backupSnapshotAt: new Date(now - 5_000).toISOString(), restoreResultDigest: digest("3"),
      productionIdentityDigest: digest("4"), writerDrainDigest: digest("5"), writerTopologyDigest: digest("6"),
      issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
      authorizationId: randomUUID(), nonce: randomUUID(), executionMode: INBODY_ONLINE_EXPANSION_MODE,
    });
    const envelope = createAuthorizationEnvelope(claims, {
      keyId: "test-key", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }), allowlist,
    });
    const receipt = {
      schemaVersion: 1, ready: true, executionMode: INBODY_ONLINE_EXPANSION_MODE,
      authorizationId: claims.authorizationId, manifestId: claims.manifestId, releaseSha: claims.releaseSha,
      currentMainSha: claims.currentMainSha, workflowId: claims.workflowId, workflowRunId: claims.workflowRunId,
      workflowRunAttempt: claims.workflowRunAttempt, actorId: claims.actorId, pending,
      pendingSetDigest: claims.pendingSetDigest, preflightRunId: claims.preflightRunId,
      preflightRunAttempt: claims.preflightRunAttempt, preflightResultDigest: claims.preflightResultDigest,
      backupArtifactId: claims.backupArtifactId, backupArtifactDigest: claims.backupArtifactDigest,
      backupSnapshotAt: claims.backupSnapshotAt, restoreResultDigest: claims.restoreResultDigest,
      productionIdentityDigest: claims.productionIdentityDigest, preflightWriterDrainDigest: claims.writerDrainDigest,
      preflightWriterTopologyDigest: claims.writerTopologyDigest, finalWriterDrainDigest: digest("7"),
      finalWriterTopologyDigest: digest("8"), finalOnlineDatabaseObservedAt: new Date(now).toISOString(),
      finalOnlineTopologyObservedAt: new Date(now).toISOString(), postSchemaDigest: digest("9"),
      verifiedAt: new Date(now).toISOString(),
    };
    const args = { receipt, envelope, allowlist, currentWorkflowId: "800", currentWorkflowRunId: "102",
      currentWorkflowRunAttempt: 1, currentMainSha: sha("d"), releaseSha: sha("d"), now };
    expect(verifyFinalGuardReceipt(args).verified).toBe(true);
    const missingMode = { ...receipt }; delete missingMode.executionMode;
    expect(() => verifyFinalGuardReceipt({ ...args, receipt: missingMode })).toThrow("malformed");
    expect(() => verifyFinalGuardReceipt({ ...args, receipt: { ...receipt, executionMode: "maintenance" } })).toThrow();
  });
});
