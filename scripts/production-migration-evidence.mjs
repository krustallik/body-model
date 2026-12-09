import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { canonicalSha256, INBODY_ONLINE_EXPANSION_MIGRATIONS, INBODY_ONLINE_EXPANSION_LAST_MIGRATION, isAppliedBeyondInBodyOnlineSet } from "./production-migration-authorization.mjs";
import { evaluateProductionWriterDrain } from "./production-writer-drain.mjs";
import { PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT } from "./production-writer-drain.mjs";
import { validatePreviousAppProvenanceBinding } from "./production-previous-app-provenance.mjs";

async function readJson(filePath) { return JSON.parse(await readFile(filePath, "utf8")); }

const INBODY_REPORT_DATA_MIGRATIONS = INBODY_ONLINE_EXPANSION_MIGRATIONS;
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

function appliedMigrationNames(preflightResult) {
  return new Set((Array.isArray(preflightResult?.migrations) ? preflightResult.migrations : [])
    .filter((row) => row?.finishedAt && !row?.rolledBackAt)
    .map((row) => row.name));
}

function assertExactOnlineExpansion({ rawReport, preflightResult, now }) {
  const pending = preflightResult?.pending;
  if (preflightResult?.readyForOnlineExpansion !== true
    || preflightResult?.readyForOwnerAuthorization !== true
    || preflightResult?.manifestId !== "training-session-context-v1"
    || !Array.isArray(pending) || JSON.stringify([...pending].sort()) !== JSON.stringify(INBODY_REPORT_DATA_MIGRATIONS)
    || !INBODY_ONLINE_PRIOR_MIGRATIONS.every((name) => appliedMigrationNames(preflightResult).has(name))
    || [...appliedMigrationNames(preflightResult)].some((name) => isAppliedBeyondInBodyOnlineSet(name))) {
    throw new Error("Online migration evidence is restricted to the exact ready InBody reportData expansion and reviewed prior history.");
  }
  if (preflightResult.writerDrainReady !== false
    || preflightResult.preMaintenanceTopologyReady !== true
    || preflightResult.preMaintenanceAppState !== "running") {
    throw new Error("Online InBody evidence must attest serving topology readiness without a writer-drain claim.");
  }
  if (canonicalSha256(preflightResult.writerDrain) !== preflightResult.writerDrainDigest
    || canonicalSha256(rawReport.writerDrain) !== preflightResult.writerDrainDigest) {
    throw new Error("Online InBody database/topology observation differs from the signed preflight result.");
  }
  const observation = rawReport?.writerDrain;
  const topology = observation?.topology;
  const observedAt = Date.parse(observation?.observedAt ?? "");
  const topologyObservedAt = Date.parse(topology?.observedAt ?? "");
  const ageOk = (timestamp) => Number.isFinite(timestamp) && timestamp >= now - 5 * 60_000 && timestamp <= now + 60_000;
  if (observation?.schemaVersion !== 1 || !Number.isSafeInteger(observation?.observerPid) || observation.observerPid < 1
    || observation.observerApplicationName !== "bodycast-production-preflight"
    || !Array.isArray(observation.activeClientBackends)
    || !ageOk(observedAt) || !ageOk(topologyObservedAt)) {
    throw new Error("Online InBody evidence lacks a fresh, identified PostgreSQL and serving-topology observation.");
  }
  if (!Array.isArray(rawReport.conflictingLocks) || rawReport.conflictingLocks.length !== 0
    || !Array.isArray(rawReport.preparedTransactions) || rawReport.preparedTransactions.length !== 0) {
    throw new Error("Online InBody expansion requires a clear DDL-conflicting lock inventory and no prepared transactions.");
  }
  if (!topology || topology.schemaVersion !== 1 || topology.contract !== PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT
    || topology.ready !== true || !Array.isArray(topology.blockers) || topology.blockers.length !== 0
    || topology.app?.state !== "running" || topology.app.health !== "healthy"
    || topology.routeFile?.verified !== true || topology.routeFile.servingResponse !== true
    || topology.routeFile.maintenanceResponse !== false || topology.routeFile.containsReverseProxy !== true
    || topology.caddy?.state !== "running" || topology.caddy.configValidated !== true) {
    throw new Error("Online InBody expansion requires the exact healthy prior app and serving Caddy route.");
  }
  if (!/^[a-f0-9]{64}$/.test(String(topology.app.containerId ?? ""))
    || !/^sha256:[a-f0-9]{64}$/.test(String(topology.app.imageId ?? ""))
    || !(topology.app.releaseSha === "unavailable" || /^[a-f0-9]{40}$/.test(String(topology.app.releaseSha ?? "")))) {
    throw new Error("Online serving topology lacks immutable prior-app identity fields.");
  }
  if (preflightResult.previousAppProvenance !== null && preflightResult.previousAppProvenance !== undefined) {
    throw new Error("Online InBody evidence must use its signed serving-topology witness, not maintenance-only app provenance.");
  }
  if (rawReport.identity?.database !== "bodycast"
    || canonicalSha256(rawReport.identity) !== canonicalSha256(preflightResult.identity)) {
    throw new Error("Online InBody database identity differs from the reviewed preflight identity.");
  }
  if (!/^[a-f0-9]{64}$/.test(String(rawReport.logicalDataFingerprint ?? ""))) {
    throw new Error("Online InBody preflight must retain a valid baseline fingerprint for evidence provenance.");
  }
}

export function createPreflightEvidence({ rawReport, preflightResult, restoreResult, snapshotStartedAt, backupBytes, context,
  executionMode = "maintenance", now = Date.now() }) {
  if (!new Set(["maintenance", "online-expansion"]).has(executionMode)) throw new Error("Migration execution mode is unsupported.");
  if (preflightResult?.readyForOwnerAuthorization !== true) throw new Error("Cannot attest a blocked production preflight.");
  if (restoreResult?.verified !== true || restoreResult?.postflightReady !== true) throw new Error("Cannot attest an unverified disposable restore or migration rehearsal.");
  if (preflightResult.manifestId !== context.manifestId || preflightResult.identity?.database !== "bodycast") {
    throw new Error("Preflight report does not match the released manifest or expected production database.");
  }
  if (executionMode === "online-expansion") {
    assertExactOnlineExpansion({ rawReport, preflightResult, now });
  } else {
    const previousAppProvenance = preflightResult.previousAppProvenance;
    try { validatePreviousAppProvenanceBinding(previousAppProvenance); }
    catch { throw new Error("Versioned previous-app identity is missing or malformed in the signed preflight result."); }
    const writerDrain = evaluateProductionWriterDrain(rawReport);
    if (!writerDrain.ready || preflightResult.writerDrainReady !== true
      || canonicalSha256(rawReport.writerDrain) !== preflightResult.writerDrainDigest) {
      throw new Error("Preflight writer-drain/topology evidence is missing, blocked, or differs from the evaluated result.");
    }
  }
  if (!Buffer.isBuffer(backupBytes) || backupBytes.length === 0) throw new Error("Encrypted production backup is missing or empty.");
  const backupSnapshot = Date.parse(snapshotStartedAt);
  if (!Number.isFinite(backupSnapshot) || backupSnapshot > now + 60_000) throw new Error("Production pg_dump start timestamp is invalid.");
  if (!/^[a-f0-9]{64}$/.test(String(restoreResult.postSchemaDigest ?? ""))) throw new Error("Disposable post-migration schema digest is missing.");
  if (executionMode === "maintenance" && (!/^[a-f0-9]{64}$/.test(String(preflightResult.logicalDataFingerprint ?? ""))
    || restoreResult.logicalDataFingerprint !== preflightResult.logicalDataFingerprint)) {
    throw new Error("Full logical data fingerprint from the current database does not match the encrypted backup restore.");
  }
  return {
    schemaVersion: executionMode === "online-expansion" ? 2 : 1,
    ...(executionMode === "online-expansion" ? { executionMode } : {}),
    verified: true,
    repository: "krustallik/body-model",
    workflowPath: ".github/workflows/production-migration-preflight.yml",
    workflowRunId: String(context.workflowRunId),
    workflowRunAttempt: Number(context.workflowRunAttempt),
    releaseSha: context.releaseSha,
    manifestId: context.manifestId,
    pendingMigrationNames: [...preflightResult.pending].sort(),
    pendingSetDigest: canonicalSha256([...preflightResult.pending].sort()),
    preflightResultDigest: canonicalSha256(preflightResult),
    previousAppProvenance: executionMode === "online-expansion" ? null : preflightResult.previousAppProvenance,
    backupFileDigest: createHash("sha256").update(backupBytes).digest("hex"),
    backupSnapshotAt: new Date(backupSnapshot).toISOString(),
    restoreResultDigest: canonicalSha256(restoreResult),
    productionIdentityDigest: canonicalSha256(rawReport.identity),
    logicalDataFingerprint: executionMode === "online-expansion" ? null : preflightResult.logicalDataFingerprint,
    writerDrainDigest: canonicalSha256(rawReport.writerDrain),
    writerTopologyDigest: canonicalSha256(rawReport.writerDrain.topology),
    postSchemaDigest: restoreResult.postSchemaDigest,
    createdAt: new Date(now).toISOString(),
  };
}

async function main() {
  const [rawReportPath, preflightResultPath, restoreResultPath, snapshotPath, backupPath, outputPath] = process.argv.slice(2);
  if (![rawReportPath, preflightResultPath, restoreResultPath, snapshotPath, backupPath, outputPath].every(Boolean)) {
    throw new Error("Usage: production-migration-evidence.mjs <raw-report.json> <preflight-result.json> <restore-result.json> <snapshot-start.txt> <backup.enc> <output.json>");
  }
  const [rawReport, preflightResult, restoreResult, snapshotStartedAt, backupBytes] = await Promise.all([
    readJson(rawReportPath), readJson(preflightResultPath), readJson(restoreResultPath), readFile(snapshotPath, "utf8").then((value) => value.trim()),
    readFile(backupPath),
  ]);
  const evidence = createPreflightEvidence({ rawReport, preflightResult, restoreResult, snapshotStartedAt, backupBytes,
    executionMode: process.env.BODYCAST_MIGRATION_EXECUTION_MODE ?? "maintenance", context: {
    workflowRunId: process.env.GITHUB_RUN_ID,
    workflowRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
    releaseSha: process.env.RELEASE_SHA,
    manifestId: process.env.MANIFEST_ID,
  } });
  await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  process.stdout.write(JSON.stringify({ preflightResultDigest: evidence.preflightResultDigest, restoreResultDigest: evidence.restoreResultDigest }) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
