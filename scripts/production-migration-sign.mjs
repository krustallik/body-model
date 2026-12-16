import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClaimsFromPreflight, createAuthorizationEnvelope, canonicalSha256, assertExactMigrationConfirmation, INBODY_ONLINE_EXPANSION_MIGRATIONS, INBODY_ONLINE_EXPANSION_LAST_MIGRATION, isAppliedBeyondInBodyOnlineSet } from "./production-migration-authorization.mjs";
import { verifyPreflightArtifactMetadata } from "./production-migration-release.mjs";
import { assertPinnedOwnerId } from "./github-owner-identity.mjs";
import { assertPreMaintenanceStorageHeadroom } from "./production-migration-preflight.mjs";
import { PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT } from "./production-writer-drain.mjs";

const INBODY_ONLINE_PRIOR_MIGRATIONS = Object.freeze([
  "20261128120000_scope_v7_source_invalidation_by_profile",
  "20261129120000_backfill_v7_profile_invalidation",
  "20261202120000_manual_model_recalculation_generation",
  "20261202130000_health_sync_preferences",
  "20261203120000_manual_retrospective_training_date",
  "20261203140000_body_composition_reference_measurement",
  "20261204100000_allow_unquantified_body_composition_reference",
  "20261205120000_add_knee_friendly_training_exercises",
]);

async function json(file) { return JSON.parse(await readFile(file, "utf8")); }

export async function createSignedAuthorization({ evidence, report, restore, run, artifact, allowlist, keyId, privateKeyPem,
  confirmation, profileOneOwnershipBackfillAuthorized = false, now = Date.now(),
  executionMode = "maintenance" }) {
  const repository = "krustallik/body-model";
  if (!new Set(["maintenance", "online-expansion"]).has(executionMode)
    || (evidence?.executionMode ?? "maintenance") !== executionMode) {
    throw new Error("Signed migration execution mode is missing or differs from the attested evidence.");
  }
  if (profileOneOwnershipBackfillAuthorized !== (evidence?.manifestId === "auth-multiuser-v1")) {
    throw new Error("Production migration authorization must explicitly bind Profile 1 ownership-backfill consent to the Auth manifest.");
  }
  if (evidence?.evidenceKind === "database-only-no-app-v1" || evidence?.ddlAuthorization === false
    || (executionMode !== "online-expansion" && evidence?.previousAppProvenance === null)
    || (executionMode === "online-expansion" && evidence?.previousAppProvenance !== null)) {
    throw new Error("Preparation-only no-app evidence cannot authorize production DDL.");
  }
  if (evidence?.verified !== true || evidence?.repository !== repository) throw new Error("Preflight evidence is not verified for the canonical repository.");
  if (evidence.workflowPath !== ".github/workflows/production-migration-preflight.yml"
    || String(evidence.workflowRunId) !== String(run.id)
    || Number(evidence.workflowRunAttempt) !== Number(run.runAttempt)
    || evidence.releaseSha !== run.headSha || evidence.manifestId !== run.manifestId) {
    throw new Error("Preflight evidence does not match trusted GitHub workflow run metadata.");
  }
  if (run.status !== "completed" || run.conclusion !== "success" || run.event !== "workflow_dispatch" || run.headBranch !== "main"
    || run.workflowPath !== ".github/workflows/production-migration-preflight.yml"
    || run.repository !== repository || String(run.headSha) !== String(evidence.releaseSha)
    || String(run.displayTitle) !== `Preflight ${evidence.releaseSha} ${evidence.manifestId}${executionMode === "online-expansion" ? " online-inbody-expansion" : ""}`) {
    throw new Error("Selected preflight run is not a successful exact-SHA workflow attempt.");
  }
  assertPinnedOwnerId(run.actorId, "Migration workflow actor ID");
  if (typeof run.runStartedAt !== "string" || !Number.isFinite(Date.parse(run.runStartedAt))
    || Date.parse(run.runStartedAt) > now + 60_000) {
    throw new Error("Selected preflight run lacks trusted admission metadata.");
  }
  if (canonicalSha256(report) !== evidence.preflightResultDigest) throw new Error("Preflight report digest differs from the attested digest.");
  const pendingSetDigest = assertExactMigrationConfirmation({
    confirmation,
    releaseSha: evidence.releaseSha,
    pendingMigrationNames: report.pending,
    manifestId: evidence.manifestId,
  });
  if (report.pendingSetDigest !== pendingSetDigest
    || evidence.pendingSetDigest !== pendingSetDigest
    || JSON.stringify(evidence.pendingMigrationNames) !== JSON.stringify(report.pending)) {
    throw new Error("Exact pending migration set differs from the completed preflight evidence.");
  }
  if (report.manifestId === "training-session-context-v1"
    && JSON.stringify([...(report.pending ?? [])].sort()) === JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)
    && executionMode !== "online-expansion") {
    throw new Error("The exact InBody reportData migration cannot be signed for maintenance mode.");
  }
  assertPreMaintenanceStorageHeadroom(report?.preMaintenanceStorageHeadroom);
  if (canonicalSha256(restore) !== evidence.restoreResultDigest || restore?.verified !== true) throw new Error("Restore result digest or verified status is invalid.");
  if (canonicalSha256(report.identity) !== evidence.productionIdentityDigest) throw new Error("Production identity digest differs from the verified preflight report.");
  if (executionMode === "online-expansion") {
    if (report?.readyForOnlineExpansion !== true || report?.readyForOwnerAuthorization !== true
      || report.manifestId !== "training-session-context-v1"
      || JSON.stringify([...(report.pending ?? [])].sort()) !== JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)
      || !INBODY_ONLINE_PRIOR_MIGRATIONS.every((name) => (report.migrations ?? []).some((row) => row?.name === name && row?.finishedAt && !row?.rolledBackAt))
      || (report.migrations ?? []).some((row) => row?.finishedAt && !row?.rolledBackAt
        && isAppliedBeyondInBodyOnlineSet(row.name))) {
      throw new Error("Online migration signing is restricted to the exact ready InBody reportData migration and reviewed history.");
    }
    if (report.writerDrainReady !== false || report.preMaintenanceTopologyReady !== true
      || report.preMaintenanceAppState !== "running"
      || !Array.isArray(report.conflictingLocks) || report.conflictingLocks.length !== 0
      || !Array.isArray(report.preparedTransactions) || report.preparedTransactions.length !== 0) {
      throw new Error("Online InBody signing requires serving topology, no conflicting DDL locks, and no prepared transactions; it does not authorize writer drain.");
    }
    const topology = report.writerDrain?.topology;
    if (topology?.schemaVersion !== 1 || topology.contract !== PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT
      || topology.ready !== true || topology.app?.state !== "running" || topology.app.health !== "healthy"
      || !/^[a-f0-9]{64}$/.test(String(topology.app.containerId ?? ""))
      || !/^sha256:[a-f0-9]{64}$/.test(String(topology.app.imageId ?? ""))
      || !(topology.app.releaseSha === "unavailable" || /^[a-f0-9]{40}$/.test(String(topology.app.releaseSha ?? "")))
      || topology.routeFile?.servingResponse !== true || topology.routeFile?.maintenanceResponse !== false
      || topology.routeFile?.containsReverseProxy !== true) {
      throw new Error("Online InBody signing requires the captured prior app to remain healthy on the serving route.");
    }
    if (evidence.logicalDataFingerprint !== null) {
      throw new Error("Online expansion evidence must not assert live-to-backup full data fingerprint equality.");
    }
  } else if (!/^[a-f0-9]{64}$/.test(String(report.logicalDataFingerprint ?? ""))
    || report.logicalDataFingerprint !== evidence.logicalDataFingerprint
    || restore?.logicalDataFingerprint !== report.logicalDataFingerprint) {
    throw new Error("Full logical data fingerprint does not match the current database and encrypted-backup restore.");
  }
  if (canonicalSha256(report.writerDrain) !== evidence.writerDrainDigest
    || canonicalSha256(report.writerDrain?.topology) !== evidence.writerTopologyDigest) {
    throw new Error("Database observation or serving-topology digest differs from the verified preflight report.");
  }
  if (canonicalSha256([...report.pending].sort()) !== report.pendingSetDigest) throw new Error("Preflight pending-set digest is invalid.");
  if (report.readyForOwnerAuthorization !== true || report.manifestId !== evidence.manifestId) throw new Error("Preflight did not produce an owner-authorization-ready result.");
  verifyPreflightArtifactMetadata(artifact, run);
  if (!/^[1-9][0-9]*$/.test(String(artifact.id)) || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest)) throw new Error("Backup artifact metadata is incomplete.");
  const snapshotMs = Date.parse(evidence.backupSnapshotAt);
  const issuedMs = now;
  const expiresMs = Math.min(issuedMs + 60 * 60 * 1000, snapshotMs + 60 * 60 * 1000);
  if (!Number.isFinite(snapshotMs) || expiresMs <= issuedMs) throw new Error("Preflight snapshot is already outside its authorization freshness window.");
  const claims = createClaimsFromPreflight({
    repository,
    workflowId: String(run.authorizationWorkflowId),
    workflowPath: ".github/workflows/production-migrate.yml",
    workflowRunId: String(run.authorizationRunId),
    workflowRunAttempt: Number(run.authorizationRunAttempt),
    actorId: String(run.actorId),
    releaseSha: evidence.releaseSha,
    currentMainSha: run.canonicalMainSha,
    manifestId: evidence.manifestId,
    pendingMigrationNames: report.pending,
    preflightRunId: String(run.id),
    preflightRunAttempt: Number(run.runAttempt),
    preflightRunStartedAt: run.runStartedAt,
    preflightResultDigest: evidence.preflightResultDigest,
    backupArtifactId: String(artifact.id),
    backupArtifactDigest: artifact.digest.replace(/^sha256:/, ""),
    backupSnapshotAt: evidence.backupSnapshotAt,
    restoreResultDigest: evidence.restoreResultDigest,
    productionIdentityDigest: evidence.productionIdentityDigest,
    writerDrainDigest: evidence.writerDrainDigest,
    writerTopologyDigest: evidence.writerTopologyDigest,
    ...(executionMode === "online-expansion" ? { executionMode } : {}),
    ...(executionMode === "maintenance" ? { snapshotDataFingerprint: report.logicalDataFingerprint } : {}),
    issuedAt: new Date(issuedMs).toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    authorizationId: randomUUID(),
    nonce: randomUUID(),
    profileOneOwnershipBackfillAuthorized,
  });
  const serialized = createAuthorizationEnvelope(claims, { keyId, privateKeyPem, allowlist });
  return { serialized, claims, digest: canonicalSha256(JSON.parse(serialized)) };
}

async function main() {
  const [evidencePath, reportPath, restorePath, runPath, artifactPath, outputPath] = process.argv.slice(2);
  if (![evidencePath, reportPath, restorePath, runPath, artifactPath, outputPath].every(Boolean)) {
    throw new Error("Usage: production-migration-sign.mjs <evidence.json> <preflight-report.json> <restore-result.json> <trusted-run.json> <trusted-artifact.json> <output-envelope.json>");
  }
  const [evidence, report, restore, run, artifact, allowlist] = await Promise.all([
    json(evidencePath), json(reportPath), json(restorePath), json(runPath), json(artifactPath),
    json(new URL("./production-migration-verification-keys.json", import.meta.url)),
  ]);
  const result = await createSignedAuthorization({
    evidence, report, restore, run, artifact, allowlist,
    keyId: process.env.PRODUCTION_MIGRATION_SIGNING_KEY_ID,
    privateKeyPem: process.env.PRODUCTION_MIGRATION_ED25519_PRIVATE_KEY,
    profileOneOwnershipBackfillAuthorized: process.env.BODYCAST_PROFILE_ONE_BACKFILL_AUTHORIZED === "true",
    confirmation: process.env.BODYCAST_MIGRATION_CONFIRMATION ?? "",
    executionMode: process.env.BODYCAST_MIGRATION_EXECUTION_MODE ?? "maintenance",
  });
  await writeFile(path.resolve(outputPath), `${result.serialized}\n`, { flag: "wx", mode: 0o600 });
  process.stdout.write(JSON.stringify({ authorizationId: result.claims.authorizationId, digest: result.digest }) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
