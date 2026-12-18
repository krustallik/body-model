import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ACTIVE_ENERGY_UNIFIED_MANIFEST, TRAINING_SESSION_CONTEXT_MANIFEST, getProductionMigrationManifest } from "./production-migration-manifests.mjs";
import { canonicalSha256, assertSignedAuthorizationRequired, verifyAuthorizationEnvelope } from "./production-migration-authorization.mjs";
import { INBODY_ONLINE_EXPANSION_MODE, INBODY_ONLINE_EXPANSION_MANIFEST, INBODY_ONLINE_EXPANSION_MIGRATIONS, INBODY_ONLINE_EXPANSION_LAST_MIGRATION, isAppliedBeyondInBodyOnlineSet } from "./production-migration-authorization.mjs";
import { assertPreMaintenanceStorageHeadroom, assertProductionDatabaseIdentityMatches, evaluateProductionPreflight, verifyPostflightMatchesRestore } from "./production-migration-preflight.mjs";
import { readPackagedMigrationFiles } from "./production-migration-integrity.mjs";
import { assertFreshWriterDrain } from "./production-writer-drain.mjs";
import { matchesPostgresDatabaseIdentityDigest } from "./postgres-database-identity.mjs";
import { assertPinnedOwnerId } from "./github-owner-identity.mjs";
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

async function readJson(filePath) { return JSON.parse(await readFile(filePath, "utf8")); }

export const SNAPSHOT_READABILITY_TABLES = Object.freeze([
  "Workout", "Profile", "ModelEpisode", "PhysiologyV7Lifecycle", "DailyModelState", "StrengthDiarySession", "ExerciseCatalog",
]);

export function assertLiveDataMatchesBackupReadability(backupReadability, liveReadability) {
  const mismatches = [];
  for (const table of SNAPSHOT_READABILITY_TABLES) {
    const backupCount = backupReadability?.[table]?.rowCount;
    const liveCount = liveReadability?.[table]?.rowCount;
    const valid = Number.isSafeInteger(backupCount) && backupCount >= 0
      && Number.isSafeInteger(liveCount) && liveCount >= 0;
    if (!valid || backupCount !== liveCount) mismatches.push({ id: `snapshot-row-count:${table}`, passed: false });
  }
  if (mismatches.length) {
    throw new Error("Migration blocked: current live data readability differs from the newly restored backup or is unavailable; checks=" + JSON.stringify(mismatches));
  }
  return true;
}

export function assertLiveDataMatchesBackupFingerprint(preflightResult, evidence, restoreResult, liveReport) {
  const expected = preflightResult?.logicalDataFingerprint;
  const restore = restoreResult?.logicalDataFingerprint;
  const attested = evidence?.logicalDataFingerprint;
  const actual = liveReport?.logicalDataFingerprint;
  if (![expected, restore, attested, actual].every((value) => /^[a-f0-9]{64}$/.test(String(value ?? "")))
    || new Set([expected, restore, attested, actual]).size !== 1) {
    throw new Error("Migration blocked: complete logical database contents or sequence state differ from the freshly restored encrypted backup.");
  }
  return expected;
}

function appliedMigrationNames(preflightResult) {
  return new Set((Array.isArray(preflightResult?.migrations) ? preflightResult.migrations : [])
    .filter((row) => row?.finishedAt && !row?.rolledBackAt)
    .map((row) => row.name));
}

function assertExactOnlineInBodyMode({ executionMode, manifestId, pending, preflightResult, evidence }) {
  if (executionMode !== INBODY_ONLINE_EXPANSION_MODE
    || evidence?.executionMode !== INBODY_ONLINE_EXPANSION_MODE
    || manifestId !== INBODY_ONLINE_EXPANSION_MANIFEST
    || preflightResult?.readyForOnlineExpansion !== true
    || manifestId !== TRAINING_SESSION_CONTEXT_MANIFEST.id
    || !Array.isArray(pending)
    || JSON.stringify([...pending].sort()) !== JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)
    || !INBODY_ONLINE_PRIOR_MIGRATIONS.every((name) => appliedMigrationNames(preflightResult).has(name))
    || [...appliedMigrationNames(preflightResult)].some((name) => isAppliedBeyondInBodyOnlineSet(name))) {
    throw new Error("Online migration authorization is restricted to the exact ready InBody reportData expansion.");
  }
  if (preflightResult.writerDrainReady !== false || evidence.logicalDataFingerprint !== null
    || preflightResult.preMaintenanceTopologyReady !== true || preflightResult.preMaintenanceAppState !== "running") {
    throw new Error("Online InBody authorization cannot claim a writer drain or full live-to-backup fingerprint equality.");
  }
  if (canonicalSha256(preflightResult.writerDrain) !== evidence.writerDrainDigest
    || canonicalSha256(preflightResult.writerDrain?.topology) !== evidence.writerTopologyDigest) {
    throw new Error("Online InBody preflight serving-topology evidence differs from its signed evidence.");
  }
}

function assertOnlineServingTopologyMatchesPreflight(preflightResult, liveReport, now, maxAgeMs = 30_000) {
  const prior = preflightResult?.writerDrain?.topology;
  const live = liveReport?.writerDrain?.topology;
  const onlineServingTopology = (topology) => topology?.schemaVersion === 1
    && topology.contract === PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT
    && topology.ready === true && Array.isArray(topology.blockers) && topology.blockers.length === 0
    && topology.app?.state === "running" && topology.app.health === "healthy"
    && topology.routeFile?.verified === true && topology.routeFile.servingResponse === true
    && topology.routeFile.maintenanceResponse === false && topology.routeFile.containsReverseProxy === true;
  const same = onlineServingTopology(prior) && onlineServingTopology(live)
    && prior.app.containerId === live.app.containerId && prior.app.imageId === live.app.imageId
    && prior.app.releaseSha === live.app.releaseSha && prior.app.role === live.app.role
    && prior.database?.containerId === live.database?.containerId
    && prior.database?.name === live.database?.name
    && prior.routeFile?.sha256 === live.routeFile?.sha256
    && prior.caddy?.name === live.caddy?.name && live.caddy?.state === "running" && live.caddy?.configValidated === true;
  const observedAt = Date.parse(liveReport?.writerDrain?.observedAt ?? "");
  const topologyObservedAt = Date.parse(live?.observedAt ?? "");
  const fresh = [observedAt, topologyObservedAt].every((timestamp) => Number.isFinite(timestamp)
    && timestamp >= now - maxAgeMs && timestamp <= now + 60_000);
  if (!same || !fresh) {
    throw new Error("Online InBody expansion requires fresh lock/transaction diagnostics and the unchanged prior serving app/topology.");
  }
  if (!Array.isArray(liveReport?.conflictingLocks) || liveReport.conflictingLocks.length !== 0
    || !Array.isArray(liveReport?.preparedTransactions) || liveReport.preparedTransactions.length !== 0) {
    throw new Error("Online InBody expansion is blocked by unknown/conflicting DDL locks or prepared transactions.");
  }
  return { databaseObservedAt: liveReport.writerDrain.observedAt, topologyObservedAt: live.observedAt };
}

export function assertAuthSourceProjectionMatchesRestore({ manifestId, restoreResult, liveFingerprint }) {
  if (manifestId !== "auth-multiuser-v1") return true;
  const expected = restoreResult?.authMultiuserSourceDataFingerprint;
  if (restoreResult?.authMultiuserSourceDataProjection !== "bodycast-auth-multiuser-source-input-fingerprint-v2"
    || !/^[a-f0-9]{64}$/.test(String(expected ?? ""))
    || !/^[a-f0-9]{64}$/.test(String(liveFingerprint ?? ""))
    || liveFingerprint !== expected) {
    throw new Error("Migration blocked: live Auth source-input projection does not match the unchanged isolated migration rehearsal.");
  }
  return true;
}

export function sourceReleaseMarkerDigest(preflightResult, manifestId) {
  const witness = preflightResult?.sourceReleaseMarker;
  if (manifestId !== "training-session-context-v1") {
    if (witness !== undefined) throw new Error("Migration blocked: a source release-marker witness is not valid for this manifest.");
    return null;
  }
  if (witness === undefined) return null;
  const trainingFields = ["schemaVersion", "manifestId", "migrationOriginSha", "deploySha", "state", "workflowRunId",
    "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState", "sourceMarkerDigest",
    "compatibilityDigest", "digest", "liveAppSha"].sort();
  const glossaryFields = ["schemaVersion", "manifestId", "releaseSha", "state", "workflowRunId", "workflowRunAttempt",
    "authorizationId", "lineageDigest", "spawnState", "digest", "liveAppSha"].sort();
  const glossary = witness?.schemaVersion === 2 && witness?.manifestId === "glossary-import-v1";
  const fields = glossary ? glossaryFields : trainingFields;
  const shapeValid = witness && typeof witness === "object" && !Array.isArray(witness)
    && JSON.stringify(Object.keys(witness).sort()) === JSON.stringify(fields)
    && /^[a-f0-9]{40}$/.test(String(witness.liveAppSha ?? ""))
    && /^[a-f0-9]{64}$/.test(String(witness.digest ?? ""));
  const trainingValid = witness?.schemaVersion === 3
    && new Set(["auth-multiuser-v1", "training-session-context-v1"]).has(witness.manifestId)
    && /^[a-f0-9]{40}$/.test(String(witness.migrationOriginSha ?? ""))
    && witness.state === "app-ready" && witness.deploySha === witness.liveAppSha
    && /^[a-f0-9]{40}$/.test(String(witness.deploySha ?? ""))
    && /^[a-f0-9]{64}$/.test(String(witness.compatibilityDigest ?? ""))
    && /^[a-f0-9]{64}$/.test(String(witness.sourceMarkerDigest ?? ""));
  const glossaryValid = glossary && witness.releaseSha === "213752fe3e09aed75a5d67b8d9eb23622eeb1302"
    && witness.state === "schema-applied" && /^[1-9][0-9]*$/.test(String(witness.workflowRunId ?? ""))
    && Number.isSafeInteger(witness.workflowRunAttempt) && witness.workflowRunAttempt > 0
    && /^[A-Za-z0-9-]{16,80}$/.test(String(witness.authorizationId ?? ""))
    && /^[a-f0-9]{64}$/.test(String(witness.lineageDigest ?? "")) && witness.spawnState === "started";
  if (!shapeValid || (!trainingValid && !glossaryValid)) {
    throw new Error("Migration blocked: Training preflight lacks the exact retained live app-ready marker witness.");
  }
  return witness.digest;
}

export function verifyFinalMigrationAuthorization({ envelope, preflightResult, evidence, restoreResult, artifactMetadata, liveReport, liveMainSha, releaseSha, manifestId, allowlist, migrationChecksums, currentWorkflowId, currentWorkflowRunId, currentWorkflowRunAttempt, executionMode = "maintenance", now = Date.now() }) {
  assertSignedAuthorizationRequired({ envelope, confirmation: process.env.CONFIRM_PRODUCTION_MIGRATE });
  if (!new Set(["maintenance", INBODY_ONLINE_EXPANSION_MODE]).has(executionMode)
    || (evidence?.executionMode ?? "maintenance") !== executionMode) {
    throw new Error("Migration execution mode is missing or differs from signed preflight evidence.");
  }
  const manifest = getProductionMigrationManifest(manifestId);
  assertPreMaintenanceStorageHeadroom(preflightResult?.preMaintenanceStorageHeadroom);
  if (releaseSha !== liveMainSha) throw new Error("Migration blocked: release SHA is not the freshly fetched canonical main tip.");
  if (evidence?.verified !== true || evidence.repository !== "krustallik/body-model"
    || evidence.releaseSha !== releaseSha || evidence.manifestId !== manifest.id) {
    throw new Error("Migration blocked: preflight evidence does not match the release and reviewed manifest.");
  }
  if (preflightResult?.readyForOwnerAuthorization !== true || preflightResult.manifestId !== manifest.id) {
    throw new Error("Migration blocked: signed preflight result is missing or not ready.");
  }
  if (executionMode === INBODY_ONLINE_EXPANSION_MODE) {
    assertExactOnlineInBodyMode({ executionMode, manifestId: manifest.id, pending: preflightResult.pending, preflightResult, evidence });
  } else if (evidence?.executionMode === INBODY_ONLINE_EXPANSION_MODE) {
    throw new Error("Migration blocked: online expansion evidence cannot be downgraded to maintenance mode.");
  }
  const previousReleaseMarkerDigest = sourceReleaseMarkerDigest(preflightResult, manifest.id);
  if (canonicalSha256(preflightResult) !== evidence.preflightResultDigest) throw new Error("Migration blocked: preflight result digest differs from verified evidence.");
  if (canonicalSha256(preflightResult?.writerDrain) !== evidence.writerDrainDigest
    || canonicalSha256(preflightResult?.writerDrain?.topology) !== evidence.writerTopologyDigest
    || (executionMode === INBODY_ONLINE_EXPANSION_MODE
      ? preflightResult?.writerDrainReady !== false
      : preflightResult?.writerDrainReady !== true)) {
    throw new Error("Migration blocked: signed preflight database/topology evidence is inconsistent.");
  }
  if (canonicalSha256(restoreResult) !== evidence.restoreResultDigest || restoreResult?.verified !== true || restoreResult?.postflightReady !== true) {
    throw new Error("Migration blocked: isolated restore or disposable migration rehearsal is not verified.");
  }
  const snapshotDataFingerprint = executionMode === INBODY_ONLINE_EXPANSION_MODE
    ? null
    : assertLiveDataMatchesBackupFingerprint(preflightResult, evidence, restoreResult, liveReport);
  if (executionMode === "maintenance") {
    assertLiveDataMatchesBackupReadability(restoreResult.readability, liveReport?.readability);
  }
  assertAuthSourceProjectionMatchesRestore({
    manifestId: manifest.id,
    restoreResult,
    liveFingerprint: process.env.BODYCAST_AUTH_SOURCE_DATA_FINGERPRINT,
  });
  assertProductionDatabaseIdentityMatches(preflightResult?.identity, liveReport?.identity);
  if (canonicalSha256(preflightResult.identity) !== evidence.productionIdentityDigest) throw new Error("Migration blocked: signed preflight identity digest is inconsistent.");
  if (!matchesPostgresDatabaseIdentityDigest(liveReport?.identity, evidence.productionIdentityDigest)) throw new Error("Migration blocked: production identity changed after preflight.");
  const directories = manifestTreeNames(manifest);
  const onlineExpansion = executionMode === INBODY_ONLINE_EXPANSION_MODE;
  const readiness = evaluateProductionPreflight(liveReport, directories, manifest.id, {
    migrationChecksums, ...(onlineExpansion ? { onlineExpansion: true, now, maxPreMaintenanceAgeMs: 30_000 } : {}),
  });
  if (!readiness.readyForOwnerAuthorization) throw new Error("Migration blocked by final live readiness: " + readiness.blockers.join(" "));
  let onlineObservation = null;
  if (onlineExpansion) {
    if (readiness.readyForOnlineExpansion !== true) throw new Error("Migration blocked: fresh online expansion readiness did not pass.");
    onlineObservation = assertOnlineServingTopologyMatchesPreflight(preflightResult, liveReport, now, 30_000);
  } else {
    assertFreshWriterDrain(liveReport, { now, maxAgeMs: 30_000 });
  }
  const pending = [...readiness.pending].sort();
  const verified = verifyAuthorizationEnvelope(envelope, {
    allowlist,
    now,
    requireTrustedActorId: false,
    live: {
      repository: "krustallik/body-model",
      workflowId: String(currentWorkflowId ?? ""),
      workflowPath: ".github/workflows/production-migrate.yml",
      workflowRunId: String(currentWorkflowRunId ?? ""),
      workflowRunAttempt: Number(currentWorkflowRunAttempt),
      releaseSha,
      currentMainSha: liveMainSha,
      manifestId: manifest.id,
      pendingMigrationNames: pending,
      pendingSetDigest: canonicalSha256(pending),
      preflightRunId: evidence.workflowRunId,
      preflightRunAttempt: evidence.workflowRunAttempt,
      preflightResultDigest: canonicalSha256(preflightResult),
      backupSnapshotAt: evidence.backupSnapshotAt,
      restoreResultDigest: canonicalSha256(restoreResult),
      // The matcher above binds this signed historical digest to the validated
      // current bare-address identity. Keep the signed projection for the
      // envelope comparison so existing /32 preflight authorizations remain
      // verifiable without changing their claims.
      productionIdentityDigest: evidence.productionIdentityDigest,
      writerDrainDigest: evidence.writerDrainDigest,
      writerTopologyDigest: evidence.writerTopologyDigest,
      ...(onlineExpansion ? { executionMode } : {}),
      ...(onlineExpansion ? {} : { snapshotDataFingerprint }),
      ...(manifest.id === "auth-multiuser-v1" ? { profileOneOwnershipBackfillAuthorized: true } : {}),
    },
  });
  assertPinnedOwnerId(verified.payload.actorId, "Signed migration owner actor ID");
  if (String(artifactMetadata?.id) !== verified.payload.backupArtifactId
    || String(artifactMetadata?.digest).replace(/^sha256:/, "") !== verified.payload.backupArtifactDigest
    || String(artifactMetadata?.workflowRunId) !== verified.payload.preflightRunId
    || Number(artifactMetadata?.workflowRunAttempt) !== Number(verified.payload.preflightRunAttempt)
    || String(artifactMetadata?.authorizationWorkflowId) !== verified.payload.workflowId
    || String(artifactMetadata?.authorizationRunId) !== verified.payload.workflowRunId
    || Number(artifactMetadata?.authorizationRunAttempt) !== Number(verified.payload.workflowRunAttempt)
    || String(currentWorkflowId) !== verified.payload.workflowId
    || String(currentWorkflowRunId) !== verified.payload.workflowRunId
    || Number(currentWorkflowRunAttempt) !== Number(verified.payload.workflowRunAttempt)
    || String(evidence.workflowRunId) !== verified.payload.preflightRunId
    || Number(evidence.workflowRunAttempt) !== Number(verified.payload.preflightRunAttempt)) {
    throw new Error("Migration blocked: artifact id/digest/run provenance differs from the signed authorization.");
  }
  const receipt = {
    schemaVersion: 1,
    ready: true,
    ...(onlineExpansion ? { executionMode } : {}),
    authorizationId: verified.authorizationId,
    manifestId: manifest.id,
    releaseSha,
    currentMainSha: liveMainSha,
    workflowId: verified.payload.workflowId,
    workflowRunId: verified.payload.workflowRunId,
    workflowRunAttempt: verified.payload.workflowRunAttempt,
    actorId: verified.payload.actorId,
    pending,
    pendingSetDigest: verified.payload.pendingSetDigest,
    preflightRunId: verified.payload.preflightRunId,
    preflightRunAttempt: verified.payload.preflightRunAttempt,
    preflightResultDigest: verified.payload.preflightResultDigest,
    backupArtifactId: verified.payload.backupArtifactId,
    backupArtifactDigest: verified.payload.backupArtifactDigest,
    backupSnapshotAt: verified.payload.backupSnapshotAt,
    restoreResultDigest: verified.payload.restoreResultDigest,
    productionIdentityDigest: verified.payload.productionIdentityDigest,
    preflightWriterDrainDigest: verified.payload.writerDrainDigest,
    preflightWriterTopologyDigest: verified.payload.writerTopologyDigest,
    finalWriterDrainDigest: canonicalSha256(liveReport.writerDrain),
    finalWriterTopologyDigest: canonicalSha256(liveReport.writerDrain.topology),
    ...(onlineExpansion ? {
      finalOnlineDatabaseObservedAt: onlineObservation.databaseObservedAt,
      finalOnlineTopologyObservedAt: onlineObservation.topologyObservedAt,
    } : {
      finalWriterDrainObservedAt: liveReport.writerDrain.observedAt,
      finalTopologyObservedAt: liveReport.writerDrain.topology.observedAt,
    }),
    postSchemaDigest: restoreResult.postSchemaDigest,
    ...(onlineExpansion ? {} : { snapshotDataFingerprint }),
    ...(previousReleaseMarkerDigest ? { sourceReleaseMarkerDigest: previousReleaseMarkerDigest } : {}),
    verifiedAt: new Date(now).toISOString(),
  };
  return receipt;
}

export function verifyFinalGuardReceipt({ receipt, envelope, allowlist, currentWorkflowId, currentWorkflowRunId, currentWorkflowRunAttempt, currentMainSha, releaseSha, now = Date.now() }) {
  const onlineExpansion = receipt?.executionMode === INBODY_ONLINE_EXPANSION_MODE;
  const fields = [
    "schemaVersion", "ready", "authorizationId", "manifestId", "releaseSha", "currentMainSha", "workflowId",
    "workflowRunId", "workflowRunAttempt", "actorId", "pending", "pendingSetDigest", "preflightRunId", "preflightRunAttempt",
    "preflightResultDigest", "backupArtifactId", "backupArtifactDigest", "backupSnapshotAt", "restoreResultDigest",
    "productionIdentityDigest", "preflightWriterDrainDigest", "preflightWriterTopologyDigest",
    "finalWriterDrainDigest", "finalWriterTopologyDigest",
    ...(onlineExpansion ? ["executionMode", "finalOnlineDatabaseObservedAt", "finalOnlineTopologyObservedAt"]
      : ["finalWriterDrainObservedAt", "finalTopologyObservedAt", "snapshotDataFingerprint"]),
    "postSchemaDigest", "verifiedAt",
    ...(receipt?.sourceReleaseMarkerDigest !== undefined ? ["sourceReleaseMarkerDigest"] : []),
  ].sort();
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)
    || JSON.stringify(Object.keys(receipt).sort()) !== JSON.stringify(fields)) {
    throw new Error("Migration blocked: final guard receipt is missing, malformed, or has unsupported fields.");
  }
  if (receipt.schemaVersion !== 1 || receipt.ready !== true || !Array.isArray(receipt.pending)
    || [...receipt.pending].sort().join("\0") !== receipt.pending.join("\0")
    || !/^[a-f0-9]{64}$/.test(String(receipt.postSchemaDigest ?? ""))
    || !/^[a-f0-9]{64}$/.test(String(receipt.preflightWriterDrainDigest ?? ""))
    || !/^[a-f0-9]{64}$/.test(String(receipt.preflightWriterTopologyDigest ?? ""))
    || !/^[a-f0-9]{64}$/.test(String(receipt.finalWriterDrainDigest ?? ""))
    || !/^[a-f0-9]{64}$/.test(String(receipt.finalWriterTopologyDigest ?? ""))
    || (!onlineExpansion && !/^[a-f0-9]{64}$/.test(String(receipt.snapshotDataFingerprint ?? "")))
    || (onlineExpansion && (receipt.manifestId !== INBODY_ONLINE_EXPANSION_MANIFEST
      || JSON.stringify(receipt.pending) !== JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)))
    || (!onlineExpansion && receipt.executionMode !== undefined && receipt.executionMode !== "maintenance")
    || (receipt.sourceReleaseMarkerDigest !== undefined
      && !/^[a-f0-9]{64}$/.test(String(receipt.sourceReleaseMarkerDigest)))) {
    throw new Error("Migration blocked: final guard receipt is incomplete or not ready.");
  }
  const timestamps = onlineExpansion
    ? [["online database", receipt.finalOnlineDatabaseObservedAt], ["online topology", receipt.finalOnlineTopologyObservedAt]]
    : [["writer-drain", receipt.finalWriterDrainObservedAt], ["topology", receipt.finalTopologyObservedAt]];
  for (const [label, value] of timestamps) {
    const ageMs = now - Date.parse(value);
    if (!Number.isFinite(ageMs) || ageMs < -60_000 || ageMs > 5 * 60_000) {
      throw new Error(`Migration blocked: final ${label} evidence is stale or from the future.`);
    }
  }
  const verified = verifyAuthorizationEnvelope(envelope, {
    allowlist,
    now,
    requireTrustedActorId: false,
    live: {
      repository: "krustallik/body-model",
      workflowId: String(currentWorkflowId ?? ""),
      workflowPath: ".github/workflows/production-migrate.yml",
      workflowRunId: String(currentWorkflowRunId ?? ""),
      workflowRunAttempt: Number(currentWorkflowRunAttempt),
      releaseSha,
      currentMainSha,
      manifestId: receipt.manifestId,
      pendingMigrationNames: receipt.pending,
      pendingSetDigest: receipt.pendingSetDigest,
      preflightRunId: receipt.preflightRunId,
      preflightRunAttempt: receipt.preflightRunAttempt,
      preflightResultDigest: receipt.preflightResultDigest,
      backupArtifactId: receipt.backupArtifactId,
      backupArtifactDigest: receipt.backupArtifactDigest,
      backupSnapshotAt: receipt.backupSnapshotAt,
      restoreResultDigest: receipt.restoreResultDigest,
      productionIdentityDigest: receipt.productionIdentityDigest,
      writerDrainDigest: receipt.preflightWriterDrainDigest,
      writerTopologyDigest: receipt.preflightWriterTopologyDigest,
      ...(onlineExpansion ? { executionMode: receipt.executionMode } : { snapshotDataFingerprint: receipt.snapshotDataFingerprint }),
    },
  });
  const payload = verified.payload;
  const receiptClaims = {
    authorizationId: payload.authorizationId,
    manifestId: payload.manifestId,
    releaseSha: payload.releaseSha,
    currentMainSha: payload.currentMainSha,
    workflowId: payload.workflowId,
    workflowRunId: payload.workflowRunId,
    workflowRunAttempt: payload.workflowRunAttempt,
    actorId: payload.actorId,
    pending: payload.pendingMigrationNames,
    pendingSetDigest: payload.pendingSetDigest,
    preflightRunId: payload.preflightRunId,
    preflightRunAttempt: payload.preflightRunAttempt,
    preflightResultDigest: payload.preflightResultDigest,
    backupArtifactId: payload.backupArtifactId,
    backupArtifactDigest: payload.backupArtifactDigest,
    backupSnapshotAt: payload.backupSnapshotAt,
    restoreResultDigest: payload.restoreResultDigest,
    productionIdentityDigest: payload.productionIdentityDigest,
    preflightWriterDrainDigest: payload.writerDrainDigest,
    preflightWriterTopologyDigest: payload.writerTopologyDigest,
    ...(onlineExpansion ? { executionMode: payload.executionMode } : {}),
    ...(onlineExpansion ? {} : { snapshotDataFingerprint: payload.snapshotDataFingerprint }),
  };
  for (const [field, expected] of Object.entries(receiptClaims)) {
    if (JSON.stringify(receipt[field]) !== JSON.stringify(expected)) throw new Error("Migration blocked: final guard receipt differs from signed claim " + field + ".");
  }
  const verifiedAt = Date.parse(receipt.verifiedAt);
  const issuedAt = Date.parse(payload.issuedAt);
  if (!Number.isFinite(verifiedAt) || verifiedAt < issuedAt || verifiedAt > now + 60_000) {
    throw new Error("Migration blocked: final guard receipt timestamp is invalid.");
  }
  return { verified: true, authorizationId: verified.authorizationId, payload, receipt };
}

function manifestTreeNames(manifest) {
  const names = process.env.BODYCAST_MIGRATION_DIRECTORIES;
  if (!names) throw new Error("Migration blocked: full release-tree migration list is unavailable.");
  const parsed = JSON.parse(names);
  if (!Array.isArray(parsed) || !parsed.length
    || parsed.some((name) => typeof name !== "string" || !/^\d{14}_[A-Za-z0-9_]+$/.test(name))
    || new Set(parsed).size !== parsed.length) {
    throw new Error("Migration blocked: release migration tree is missing or malformed.");
  }
  if (manifest.dynamicMigrationSet !== true && !parsed.includes(manifest.migrations[0]?.name)) {
    throw new Error("Migration blocked: release migration tree does not match the manifest.");
  }
  return parsed;
}

export function verifyPostflightResult({ report, restoreResult, migrationDirectories, manifestId = ACTIVE_ENERGY_UNIFIED_MANIFEST.id,
  authSourceDataFingerprint = process.env.BODYCAST_AUTH_SOURCE_DATA_FINGERPRINT, migrationChecksums }) {
  const result = verifyPostflightMatchesRestore(report, restoreResult, migrationDirectories, manifestId, { migrationChecksums });
  if (result.ready) {
    assertAuthSourceProjectionMatchesRestore({ manifestId, restoreResult, liveFingerprint: authSourceDataFingerprint });
  }
  return result;
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const value = (name) => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
  if (mode === "--before-ddl") {
    const required = ["--envelope", "--preflight", "--evidence", "--restore", "--artifact", "--live-report", "--main-sha", "--release-sha", "--manifest", "--keys", "--repository", "--current-workflow-id", "--current-workflow-run-id", "--current-workflow-run-attempt"];
    for (const key of required) if (!value(key)) throw new Error("Missing required option " + key + ".");
    const [envelope, preflightResult, evidence, restoreResult, artifactMetadata, liveReport, allowlist] = await Promise.all([
      readFile(value("--envelope"), "utf8").then((s) => s.trimEnd()), readJson(value("--preflight")), readJson(value("--evidence")),
      readJson(value("--restore")), readJson(value("--artifact")), readJson(value("--live-report")), readJson(value("--keys")),
    ]);
    const repository = path.resolve(value("--repository"));
    const manifest = getProductionMigrationManifest(value("--manifest"));
    const migrationFiles = manifest.dynamicMigrationSet === true
      ? await readPackagedMigrationFiles(repository, preflightResult.blobIntegrity, preflightResult.migrationLockSha256)
      : null;
    const migrationDirectories = migrationFiles?.map(({ name }) => name)
      ?? (await readdir(path.join(repository, "prisma/migrations"), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const migrationChecksums = migrationFiles
      ? Object.fromEntries(migrationFiles.map(({ name, sha256 }) => [name, sha256]))
      : undefined;
    process.env.BODYCAST_MIGRATION_DIRECTORIES = JSON.stringify(migrationDirectories);
    const result = verifyFinalMigrationAuthorization({
      envelope, preflightResult, evidence, restoreResult, artifactMetadata, liveReport,
      liveMainSha: value("--main-sha"), releaseSha: value("--release-sha"),
      manifestId: value("--manifest"), allowlist, migrationChecksums,
      currentWorkflowId: value("--current-workflow-id"),
      currentWorkflowRunId: value("--current-workflow-run-id"),
      currentWorkflowRunAttempt: Number(value("--current-workflow-run-attempt")),
      executionMode: process.env.BODYCAST_MIGRATION_EXECUTION_MODE ?? "maintenance",
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (mode === "--after-ddl") {
    const required = ["--report", "--restore", "--preflight", "--manifest", "--repository"];
    for (const key of required) if (!value(key)) throw new Error("Missing required option " + key + ".");
    const [report, restoreResult, preflightResult] = await Promise.all([
      readJson(value("--report")), readJson(value("--restore")), readJson(value("--preflight")),
    ]);
    const repository = path.resolve(value("--repository"));
    const manifestId = value("--manifest");
    const manifest = getProductionMigrationManifest(manifestId);
    const migrationFiles = manifest.dynamicMigrationSet === true
      ? await readPackagedMigrationFiles(repository, preflightResult.blobIntegrity, preflightResult.migrationLockSha256)
      : null;
    const migrationDirectories = migrationFiles?.map(({ name }) => name)
      ?? (await readdir(path.join(repository, "prisma/migrations"), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const migrationChecksums = migrationFiles
      ? Object.fromEntries(migrationFiles.map(({ name, sha256 }) => [name, sha256]))
      : undefined;
    const result = verifyPostflightResult({ report, restoreResult, migrationDirectories, manifestId, migrationChecksums });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.ready) process.exitCode = 1;
    return;
  }
  throw new Error("Usage: production-migration-final-guard.mjs --before-ddl|--after-ddl ...");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { process.stderr.write(error.message + "\n"); process.exitCode = 1; });
}
