import { spawn as nodeSpawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isBackupFresh, withPrismaLockTimeout } from "./production-migration-release.mjs";
import { verifyFinalGuardReceipt } from "./production-migration-final-guard.mjs";
import { canonicalSha256, INBODY_ONLINE_EXPANSION_MIGRATIONS } from "./production-migration-authorization.mjs";
import { isCanonicalPostgresDatabaseIdentity, matchesPostgresDatabaseIdentityDigest, normalizePostgresDatabaseIdentityRow } from "./postgres-database-identity.mjs";
import { acknowledgePrismaSpawn, readProductionReleaseMarker, readTrainingPredecessorMarker, validateGlossaryMigrationSourceMarker, writeDdlStartingMarker } from "./production-release-marker.mjs";

function reject(message) {
  throw new Error("Refusing Prisma DDL: " + message);
}

export async function readPrismaDatabaseIdentity(databaseUrl) {
  if (typeof databaseUrl !== "string" || !databaseUrl) reject("final DATABASE_URL is missing.");
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const rows = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRawUnsafe("SELECT set_config('application_name', 'bodycast-prisma-ddl-guard', false)");
      return transaction.$queryRawUnsafe(`
      SELECT current_database() AS "database",
        (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS "databaseOid",
        (SELECT system_identifier::text FROM pg_control_system()) AS "clusterSystemIdentifier",
        current_user AS "role",
        current_setting('server_version') AS "serverVersion",
        host(inet_server_addr()) AS "serverAddress",
        inet_server_port() AS "serverPort",
        pg_backend_pid() AS "observerPid",
        current_setting('application_name') AS "observerApplicationName",
        clock_timestamp() AS "observedAt",
        COALESCE((
          SELECT json_agg(json_build_object('present', true))
          FROM pg_stat_activity a
          WHERE a.datname = current_database() AND a.backend_type = 'client backend'
            AND a.pid <> pg_backend_pid() AND a.xact_start IS NOT NULL
        ), '[]'::json) AS "activeClientTransactions"
      `);
    });
    if (!Array.isArray(rows) || rows.length !== 1) reject("identity query returned an unexpected row count.");
    const row = rows[0];
    let identity;
    try {
      identity = normalizePostgresDatabaseIdentityRow(row);
    } catch (error) {
      reject(error?.message ?? "identity query returned an incomplete PostgreSQL endpoint.");
    }
    if (!isCanonicalPostgresDatabaseIdentity(identity)) {
      reject("identity query returned an incomplete PostgreSQL endpoint.");
    }
    const writerDrain = {
      schemaVersion: 1,
      observerPid: Number(row.observerPid),
      observerApplicationName: row.observerApplicationName,
      identityPolicy: "no-other-client-transactions",
      observedAt: row.observedAt instanceof Date ? row.observedAt.toISOString() : String(row.observedAt),
      activeClientTransactions: row.activeClientTransactions,
    };
    return { identity, writerDrain };
  } finally {
    await prisma.$disconnect();
  }
}

export function assertPrismaTargetMatchesSignedIdentity(receipt, targetState, now = Date.now()) {
  const identity = targetState?.identity;
  const writerDrain = targetState?.writerDrain;
  const observedAt = Date.parse(writerDrain?.observedAt);
  const ageMs = now - observedAt;
  const executionMode = receipt?.executionMode ?? "maintenance";
  const onlineExpansion = executionMode === "online-expansion";
  const onlineReceiptBound = !onlineExpansion || (receipt?.manifestId === "training-session-context-v1"
    && JSON.stringify(receipt?.pending) === JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)
    && Number.isFinite(Date.parse(receipt?.finalOnlineTopologyObservedAt ?? ""))
    && Number.isFinite(Date.parse(receipt?.finalOnlineDatabaseObservedAt ?? "")));
  const checks = [
    { id: "signed-execution-mode", passed: executionMode === "maintenance" || onlineExpansion },
    { id: "exact-online-expansion-receipt", passed: onlineReceiptBound },
    { id: "signed-database-identity-digest", passed: /^[a-f0-9]{64}$/.test(String(receipt?.productionIdentityDigest ?? "")) },
    { id: "canonical-postgres-identity", passed: isCanonicalPostgresDatabaseIdentity(identity) },
    { id: "exact-database-identity-match", passed: isCanonicalPostgresDatabaseIdentity(identity)
      && /^[a-f0-9]{64}$/.test(String(receipt?.productionIdentityDigest ?? ""))
      && matchesPostgresDatabaseIdentityDigest(identity, receipt.productionIdentityDigest) },
    { id: "writer-drain-schema", passed: writerDrain?.schemaVersion === 1 },
    { id: "writer-drain-observer-pid", passed: Number.isSafeInteger(writerDrain?.observerPid) && writerDrain.observerPid > 0 },
    { id: "fixed-observer-application", passed: writerDrain?.observerApplicationName === "bodycast-prisma-ddl-guard" },
    { id: "zero-other-client-transaction-policy", passed: writerDrain?.identityPolicy === "no-other-client-transactions" },
    { id: "complete-transaction-inventory", passed: Array.isArray(writerDrain?.activeClientTransactions) },
    ...(onlineExpansion ? [] : [{ id: "zero-other-client-transactions", passed: Array.isArray(writerDrain?.activeClientTransactions)
      && writerDrain.activeClientTransactions.length === 0 }]),
    { id: onlineExpansion ? "fresh-database-observation" : "fresh-writer-drain-observation",
      passed: Number.isFinite(ageMs) && ageMs >= -60_000 && ageMs <= 30_000 },
  ];
  if (checks.some((entry) => !entry.passed)) reject("final Prisma DATABASE_URL target differs from the verified production identity or writer-drain predicates failed; checks=" + JSON.stringify(checks));
  return true;
}

export function assertBackupFreshAtDdlStart(receipt, now = Date.now()) {
  const ddlStartedAt = new Date(now).toISOString();
  if (!isBackupFresh(receipt?.backupSnapshotAt, ddlStartedAt)) reject("production backup snapshot is not fresh at DDL start (maximum 60 minutes).");
  return ddlStartedAt;
}

export function assertOnlineInBodyServingTopology(receipt, preflightResult, liveReport, now = Date.now()) {
  const topology = liveReport?.writerDrain?.topology;
  const prior = preflightResult?.writerDrain?.topology;
  const dbObservedAt = Date.parse(liveReport?.writerDrain?.observedAt ?? "");
  const topologyObservedAt = Date.parse(topology?.observedAt ?? "");
  const fresh = [dbObservedAt, topologyObservedAt].every((value) => Number.isFinite(value)
    && now - value >= -60_000 && now - value <= 30_000);
  const pending = JSON.stringify(receipt?.pending) === JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS);
  const matchesPrior = prior?.app?.containerId === topology?.app?.containerId
    && prior?.app?.imageId === topology?.app?.imageId
    && prior?.app?.releaseSha === topology?.app?.releaseSha
    && prior?.app?.role === topology?.app?.role
    && prior?.database?.containerId === topology?.database?.containerId
    && prior?.database?.name === topology?.database?.name
    && prior?.routeFile?.sha256 === topology?.routeFile?.sha256
    && prior?.caddy?.name === topology?.caddy?.name;
  const serving = topology?.schemaVersion === 1
    && topology?.contract === "bodycast-compose-internal-db-pre-maintenance-v1"
    && topology?.ready === true && Array.isArray(topology?.blockers) && topology.blockers.length === 0
    && topology?.app?.state === "running" && topology?.app?.health === "healthy"
    && topology?.routeFile?.verified === true && topology?.routeFile?.servingResponse === true
    && topology?.routeFile?.maintenanceResponse === false && topology?.routeFile?.containsReverseProxy === true
    && topology?.caddy?.state === "running" && topology?.caddy?.configValidated === true;
  const priorWasServing = prior?.schemaVersion === 1
    && prior?.contract === "bodycast-compose-internal-db-pre-maintenance-v1"
    && prior?.ready === true && Array.isArray(prior?.blockers) && prior.blockers.length === 0
    && prior?.app?.state === "running" && prior?.app?.health === "healthy"
    && prior?.routeFile?.verified === true && prior?.routeFile?.servingResponse === true
    && prior?.routeFile?.maintenanceResponse === false && prior?.caddy?.state === "running"
    && prior?.caddy?.configValidated === true;
  const inventoriesClear = Array.isArray(liveReport?.conflictingLocks) && liveReport.conflictingLocks.length === 0
    && Array.isArray(liveReport?.preparedTransactions) && liveReport.preparedTransactions.length === 0;
  const digestsMatchReceipt = canonicalSha256(liveReport?.writerDrain) === receipt?.finalWriterDrainDigest
    && canonicalSha256(topology) === receipt?.finalWriterTopologyDigest
    && canonicalSha256(liveReport?.identity) === receipt?.productionIdentityDigest
    && liveReport?.writerDrain?.observedAt === receipt?.finalOnlineDatabaseObservedAt
    && topology?.observedAt === receipt?.finalOnlineTopologyObservedAt;
  if (receipt?.executionMode !== "online-expansion" || receipt?.manifestId !== "training-session-context-v1" || !pending
    || !fresh || !matchesPrior || !priorWasServing || !serving || !inventoriesClear || !digestsMatchReceipt) {
    reject("online InBody DDL requires the signed exact migration receipt and fresh healthy serving topology without a maintenance route.");
  }
  return true;
}

export async function assertPrismaMigrationAuthorized(environment = process.env, now = Date.now()) {
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) reject("DATABASE_URL is required for migrations.");
  const receiptPath = environment.BODYCAST_FINAL_GUARD_RECEIPT;
  const envelopePath = environment.BODYCAST_AUTHORIZATION_ENVELOPE;
  const keysPath = environment.BODYCAST_VERIFICATION_KEYS;
  if (!receiptPath || !envelopePath || !keysPath) reject("signed final-guard receipt, owner authorization, and verifier keys are required.");
  for (const filePath of [receiptPath, envelopePath, keysPath]) {
    const details = await lstat(filePath);
    if (!details.isFile() || details.isSymbolicLink()) reject("migration authorization path is not a regular file.");
  }
  const [receipt, envelope, allowlist] = await Promise.all([
    readFile(receiptPath, "utf8").then((value) => JSON.parse(value)),
    readFile(envelopePath, "utf8").then((value) => value.trimEnd()),
    readFile(keysPath, "utf8").then((value) => JSON.parse(value)),
  ]);
  if (environment.BODYCAST_RELEASE_SHA !== environment.BODYCAST_CANONICAL_MAIN_SHA) reject("release SHA is not the freshly checked canonical main tip.");
  const verified = verifyFinalGuardReceipt({
    receipt, envelope, allowlist,
    currentWorkflowId: environment.BODYCAST_AUTHORIZATION_WORKFLOW_ID,
    currentWorkflowRunId: environment.BODYCAST_AUTHORIZATION_RUN_ID,
    currentWorkflowRunAttempt: Number(environment.BODYCAST_AUTHORIZATION_RUN_ATTEMPT),
    currentMainSha: environment.BODYCAST_CANONICAL_MAIN_SHA,
    releaseSha: environment.BODYCAST_RELEASE_SHA,
    now,
  });
  const requestedMode = environment.BODYCAST_MIGRATION_EXECUTION_MODE ?? "maintenance";
  if (requestedMode !== (verified.receipt.executionMode ?? "maintenance")) {
    reject("requested migration mode differs from the exact signed final-guard receipt.");
  }
  assertBackupFreshAtDdlStart(verified.receipt, now);
  const preflightResultPath = path.join(path.dirname(receiptPath), "preflight-result.json");
  const preflightResult = await readFile(preflightResultPath, "utf8").then((value) => JSON.parse(value));
  if (canonicalSha256(preflightResult) !== verified.receipt.preflightResultDigest) {
    reject("signed preflight result changed before the final DDL marker transition.");
  }
  const executionMode = verified.receipt.executionMode ?? "maintenance";
  if (verified.receipt.manifestId === "training-session-context-v1"
    && JSON.stringify([...(verified.receipt.pending ?? [])].sort()) === JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)
    && executionMode !== "online-expansion") {
    reject("the exact InBody reportData migration cannot execute in maintenance mode.");
  }
  let liveReport = null;
  if (executionMode === "online-expansion") {
    const liveReportPath = path.join(path.dirname(receiptPath), "live-report-final.json");
    liveReport = await readFile(liveReportPath, "utf8").then((value) => JSON.parse(value));
    assertOnlineInBodyServingTopology(verified.receipt, preflightResult, liveReport, now);
  }
  const sourceReleaseMarker = preflightResult?.sourceReleaseMarker ?? null;
  if (sourceReleaseMarker !== null) {
    if (verified.receipt.manifestId !== "training-session-context-v1"
      || verified.receipt.sourceReleaseMarkerDigest !== sourceReleaseMarker.digest
      || !/^[a-f0-9]{64}$/.test(String(sourceReleaseMarker.digest ?? ""))) {
      reject("signed Training preflight does not bind an exact supported predecessor marker.");
    }
    if (sourceReleaseMarker.schemaVersion === 2 && sourceReleaseMarker.manifestId === "glossary-import-v1") {
      const currentMarker = await readProductionReleaseMarker(path.join(environment.BODYCAST_RELEASE_MARKER_DIRECTORY, "marker"));
      if (!currentMarker) reject("the glossary schema-applied predecessor marker is missing before the Training DDL boundary.");
      let parsed;
      try { parsed = validateGlossaryMigrationSourceMarker(currentMarker.bytes); }
      catch { reject("the live glossary predecessor marker is not the exact supported import origin."); }
      for (const key of ["schemaVersion", "manifestId", "releaseSha", "state", "workflowRunId", "workflowRunAttempt",
        "authorizationId", "lineageDigest", "spawnState", "digest"]) {
        if (parsed[key] !== sourceReleaseMarker[key]) reject("the live glossary predecessor marker differs from signed preflight evidence.");
      }
      if (currentMarker.digest !== sourceReleaseMarker.digest) reject("the live glossary predecessor digest differs from signed preflight evidence.");
    } else {
      if (sourceReleaseMarker.schemaVersion !== 3
        || !new Set(["auth-multiuser-v1", "training-session-context-v1"]).has(sourceReleaseMarker.manifestId)
        || sourceReleaseMarker.state !== "app-ready" || sourceReleaseMarker.deploySha !== sourceReleaseMarker.liveAppSha
        || !/^[a-f0-9]{40}$/.test(String(sourceReleaseMarker.deploySha ?? ""))) {
        reject("signed Training preflight does not bind a valid exact live app-ready predecessor marker.");
      }
      const currentMarker = await readTrainingPredecessorMarker(path.join(environment.BODYCAST_RELEASE_MARKER_DIRECTORY, "marker"));
      if (!currentMarker) reject("the live app-ready predecessor marker is missing before the Training DDL boundary.");
      const parsedCurrentMarker = currentMarker.marker;
      for (const key of ["schemaVersion", "manifestId", "migrationOriginSha", "deploySha", "state", "workflowRunId",
        "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState", "sourceMarkerDigest", "compatibilityDigest"]) {
        if (parsedCurrentMarker[key] !== sourceReleaseMarker[key]) reject("the live app-ready predecessor marker differs from signed preflight evidence.");
      }
      if (currentMarker.digest !== sourceReleaseMarker.digest) reject("the live app-ready predecessor marker digest differs from signed preflight evidence.");
    }
  } else if (verified.receipt.sourceReleaseMarkerDigest !== undefined) {
    reject("final guard receipt contains an unbound Training predecessor digest.");
  }
  return {
    databaseUrl,
    receipt: verified.receipt,
    envelope,
    allowlist,
    currentWorkflowId: environment.BODYCAST_AUTHORIZATION_WORKFLOW_ID,
    currentWorkflowRunId: environment.BODYCAST_AUTHORIZATION_RUN_ID,
    currentWorkflowRunAttempt: Number(environment.BODYCAST_AUTHORIZATION_RUN_ATTEMPT),
    currentMainSha: environment.BODYCAST_CANONICAL_MAIN_SHA,
    releaseSha: environment.BODYCAST_RELEASE_SHA,
    preflightResult,
    executionMode,
    ...(liveReport ? { liveReport } : {}),
  };
}

export async function startPrismaMigrationAtDdlBoundary({
  authorized,
  environment = process.env,
  now = Date.now,
  spawn = nodeSpawn,
  identityProbe = readPrismaDatabaseIdentity,
  markerWriter = writeDdlStartingMarker,
  spawnAcknowledger = acknowledgePrismaSpawn,
} = {}) {
  if (!authorized?.receipt || !authorized?.envelope || !authorized?.allowlist || !authorized?.databaseUrl) {
    reject("verified signed authorization and final live guard are required.");
  }
  const finalGuard = verifyFinalGuardReceipt({
    receipt: authorized.receipt,
    envelope: authorized.envelope,
    allowlist: authorized.allowlist,
    currentWorkflowId: authorized.currentWorkflowId,
    currentWorkflowRunId: authorized.currentWorkflowRunId,
    currentWorkflowRunAttempt: authorized.currentWorkflowRunAttempt,
    currentMainSha: authorized.currentMainSha,
    releaseSha: authorized.releaseSha,
    now: now(),
  });
  if (finalGuard.verified !== true) reject("signed final live guard could not be verified.");
  const executionMode = authorized.executionMode ?? authorized.receipt.executionMode ?? "maintenance";
  if (executionMode !== (authorized.receipt.executionMode ?? "maintenance")
    || (environment.BODYCAST_MIGRATION_EXECUTION_MODE !== undefined
      && environment.BODYCAST_MIGRATION_EXECUTION_MODE !== executionMode)) {
    reject("runtime migration mode differs from the exact signed final-guard receipt.");
  }
  if (executionMode === "online-expansion") {
    assertOnlineInBodyServingTopology(authorized.receipt, authorized.preflightResult, authorized.liveReport, now());
  }
  assertBackupFreshAtDdlStart(finalGuard.receipt, now());
  const databaseUrl = withPrismaLockTimeout(authorized.databaseUrl, 5000);
  const actualIdentity = await identityProbe(databaseUrl);
  assertPrismaTargetMatchesSignedIdentity(finalGuard.receipt, actualIdentity, now());
  assertBackupFreshAtDdlStart(finalGuard.receipt, now());
  const markerDirectory = environment.BODYCAST_RELEASE_MARKER_DIRECTORY;
  if (typeof markerDirectory !== "string" || markerDirectory !== "/run/bodycast-release-marker") {
    reject("fixed durable release-marker mount is unavailable.");
  }
  const receipt = finalGuard.receipt;
  let expectedPriorDigest = null;
  let expectedPriorMarker = null;
  let expectedPriorMode = null;
  let lineageDigest = canonicalSha256({
    authorizationId: receipt.authorizationId,
    releaseSha: receipt.releaseSha,
    workflowRunId: String(receipt.workflowRunId),
    workflowRunAttempt: Number(receipt.workflowRunAttempt),
  });
  if (authorized.preflightResult?.sourceReleaseMarker) {
    if (receipt.manifestId !== "training-session-context-v1") reject("Predecessor handoff is restricted to Training session-context migration.");
    const source = authorized.preflightResult.sourceReleaseMarker;
    if (expectedPriorDigest !== null) reject("multiple prior marker transitions were requested.");
    expectedPriorDigest = source.digest;
    expectedPriorMarker = source;
    expectedPriorMode = source.schemaVersion === 2 && source.manifestId === "glossary-import-v1"
      ? "glossary-schema-applied-to-training-session-context" : "app-ready-to-training-session-context";
    lineageDigest = canonicalSha256({
      authorizationId: receipt.authorizationId,
      releaseSha: receipt.releaseSha,
      workflowRunId: String(authorized.currentWorkflowRunId),
      workflowRunAttempt: Number(authorized.currentWorkflowRunAttempt),
      sourceMarkerDigest: source.digest,
    });
  }
  const marker = await markerWriter({
    markerDirectory,
    releaseSha: authorized.releaseSha,
    manifestId: receipt.manifestId,
    workflowRunId: authorized.currentWorkflowRunId,
    workflowRunAttempt: authorized.currentWorkflowRunAttempt,
    authorizationId: receipt.authorizationId,
    lineageDigest,
    expectedPriorDigest,
    expectedPriorMarker,
    expectedPriorMode,
  });
  let child;
  try {
    child = spawn("npx", ["prisma", "migrate", "deploy"], {
      stdio: "inherit",
      env: { ...environment, DATABASE_URL: databaseUrl },
      shell: false,
      cwd: path.resolve("/app"),
    });
  } catch (error) {
    reject("Prisma process creation failed before spawn; durable marker remains ddl-starting. " + (error?.message ?? ""));
  }
  return new Promise((resolve, rejectPromise) => {
    let spawnAcknowledged = false;
    let spawnFailure = null;
    let spawnAcknowledgement = Promise.resolve();
    child.once("spawn", async () => {
      spawnAcknowledgement = spawnAcknowledger({ markerPath: marker.markerPath, expectedDigest: marker.digest })
        .then(() => {
          spawnAcknowledged = true;
        })
        .catch((error) => {
        spawnFailure = error;
        child.kill("SIGTERM");
        });
    });
    child.once("error", async (error) => {
      await spawnAcknowledgement;
      const phase = spawnAcknowledged ? "after spawn" : "before a confirmed spawn";
      rejectPromise(new Error(`Refusing Prisma DDL: Prisma process error ${phase}; durable marker remains blocking. ${error?.message ?? ""}`));
    });
    child.once("close", async (status, signal) => {
      await spawnAcknowledgement;
      if (spawnFailure) {
        rejectPromise(new Error("Refusing Prisma DDL: durable spawn acknowledgement failed; durable ddl-starting marker remains blocking."));
        return;
      }
      // The spawn event is delivered before exit. Wait one event-loop turn for its
      // fsync-backed marker acknowledgement to settle before reporting completion.
      setImmediate(() => {
        if (!spawnAcknowledged) {
          rejectPromise(new Error("Refusing Prisma DDL: child exited without a durable spawn acknowledgement; marker remains blocking."));
          return;
        }
        resolve({ status: status ?? 1, signal: signal ?? null });
      });
    });
  });
}

async function main() {
  const authorized = await assertPrismaMigrationAuthorized();
  const result = await startPrismaMigrationAtDdlBoundary({ authorized });
  if (result.error) throw result.error;
  if (result.signal) reject("Prisma migrate deploy terminated by " + result.signal + ".");
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { process.stderr.write(error.message + "\n"); process.exitCode = 1; });
}
