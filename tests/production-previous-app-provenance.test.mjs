import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalSha256 } from "../scripts/production-migration-authorization.mjs";
import { createPreflightEvidence } from "../scripts/production-migration-evidence.mjs";
import { evaluateProductionWriterDrain, PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT, PRODUCTION_WRITER_TOPOLOGY_CONTRACT } from "../scripts/production-writer-drain.mjs";
import { verifyPreviousAppMigrationCompatibility, verifyRecreatedPreviousAppRuntime } from "../scripts/production-database-cutback.mjs";
import {
  LEGACY_PREVIOUS_APP_PROVENANCE,
  CUTBACK_LEGACY_PREVIOUS_APP_PROVENANCE,
  PREVIOUS_APP_COMPATIBILITY_SNAPSHOT_CONTRACT,
  SHA_PREVIOUS_APP_PROVENANCE,
  assertPreviousAppCompatibilitySnapshot,
  assertPreviousAppProvenanceBoundToPreflight,
  capturePreviousAppProvenance,
  createVerifiedCutbackReceipt,
  persistVerifiedCutbackReceipt,
  readVerifiedCutbackReceiptFromGitDir,
  parsePreviousAppProvenance,
  previousAppDatabaseCompatibilityDigests,
  previousAppImagePin,
  previousAppProvenanceBinding,
  serializePreviousAppProvenance,
  validatePreviousAppProvenanceBinding,
  verifyLegacyPreviousAppRestoredCompatibility,
  verifyPreviousAppCaptureMatchesPreflight,
  verifyPreviousAppProvenanceForSchemaHandoff,
  verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot,
  verifyPreviousAppCaptureMatchesLiveContainer,
  validateVerifiedCutbackReceipt,
} from "../scripts/production-previous-app-provenance.mjs";

const targetSha = "a".repeat(40);
const identity = Object.freeze({
  database: "bodycast", databaseOid: 16384, clusterSystemIdentifier: "7419276301947620311",
  role: "bodycast", serverVersion: "17.5", serverAddress: "172.20.0.2", serverPort: 5432,
});
const migrations = Object.freeze([{
  name: "20261001_baseline", checksum: "b".repeat(64), startedAt: "2026-10-01T00:00:00.000Z",
  finishedAt: "2026-10-01T00:01:00.000Z", rolledBackAt: null, logsFingerprint: "c".repeat(32),
}]);
const objects = Object.freeze([{ name: "DailyModelState", present: true, kind: "table", signature: "typed baseline schema" }]);
const databaseReport = Object.freeze({ identity, migrations, objects, logicalDataFingerprint: "9".repeat(64), programlessSessionCount: 0 });
const preflightResult = Object.freeze({
  readyForOwnerAuthorization: true, blockers: [], pendingExactlyExpected: true,
  identity, migrations, objects, logicalDataFingerprint: databaseReport.logicalDataFingerprint, programlessSessionCount: 0,
});
const rowCounts = Object.freeze(Object.fromEntries([
  "Workout", "Profile", "ModelEpisode", "PhysiologyV7Lifecycle", "DailyModelState", "StrengthDiarySession", "ExerciseCatalog",
].map((table) => [table, { rowCount: 4 }])));

function container(labels = {}) {
  return {
    Id: "d".repeat(64), Image: `sha256:${"e".repeat(64)}`,
    Config: {
      Labels: labels,
      Env: ["DATABASE_URL=postgresql://bodycast:secret@db/bodycast", "NODE_ENV=production"],
      Entrypoint: ["node"], Cmd: ["server.js"], User: "node", WorkingDir: "/app",
      Healthcheck: { Test: ["CMD", "wget", "http://127.0.0.1:3000/api/readiness"] }, ExposedPorts: { "3000/tcp": {} },
    },
    HostConfig: { Binds: [], Mounts: [], PortBindings: {}, RestartPolicy: { Name: "unless-stopped" } },
    Mounts: [], NetworkSettings: { Networks: { "bodycast-backend-prod": {} } }, State: { Health: { Status: "healthy" } },
  };
}

describe("versioned previous-app provenance", () => {
  it("bounds stdin before parsing an untrusted provenance record", () => {
    const script = fileURLToPath(new URL("../scripts/production-previous-app-provenance.mjs", import.meta.url));
    expect(() => execFileSync(process.execPath, [script, "--verify-record"], {
      input: "x".repeat(64 * 1024 + 1), encoding: "utf8",
    })).toThrow();
  });

  it("binds a schema-change app candidate to the schema release recorded by the Training marker", () => {
    const schemaReleaseSha = "b".repeat(40);
    const record = capturePreviousAppProvenance({ container: container(), databaseReport, targetSha: schemaReleaseSha });
    const marker = { schemaVersion: 2, manifestId: "training-session-context-v1", releaseSha: schemaReleaseSha, state: "schema-applied" };

    expect(verifyPreviousAppProvenanceForSchemaHandoff(record, { candidateSha: targetSha, marker }))
      .toEqual({ verified: true, schemaReleaseSha, candidateSha: targetSha });
    expect(() => verifyPreviousAppProvenanceForSchemaHandoff(record, {
      candidateSha: targetSha,
      marker: { ...marker, releaseSha: "3".repeat(40) },
    })).toThrow(/pre-DDL capture target SHA b{40} does not match the verified Training marker-chain SHA 3{40}/);
    expect(() => verifyPreviousAppProvenanceForSchemaHandoff(record, {
      candidateSha: targetSha,
      marker: { ...marker, manifestId: "unrelated" },
    })).toThrow(/supported Training release/);
  });

  it("binds a V3 app-ready capture to migration origin, independently of prior and current app SHAs", () => {
    const migrationOriginSha = execFileSync("git", ["rev-parse", "HEAD~3"], { encoding: "utf8" }).trim();
    const preHandoffReleaseSha = execFileSync("git", ["rev-parse", "HEAD~1"], { encoding: "utf8" }).trim();
    const currentCandidateSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const record = capturePreviousAppProvenance({ container: container(), databaseReport, targetSha: preHandoffReleaseSha });
    const marker = {
      schemaVersion: 3,
      manifestId: "training-session-context-v1",
      releaseSha: preHandoffReleaseSha,
      migrationOriginSha,
      state: "app-ready",
    };

    expect(verifyPreviousAppProvenanceForSchemaHandoff(record, {
      candidateSha: currentCandidateSha, marker, captureTargetSha: preHandoffReleaseSha,
    }))
      .toEqual({ verified: true, schemaReleaseSha: migrationOriginSha, candidateSha: currentCandidateSha });
    expect(() => verifyPreviousAppProvenanceForSchemaHandoff(
      capturePreviousAppProvenance({ container: container(), databaseReport, targetSha: migrationOriginSha }),
      { candidateSha: currentCandidateSha, marker, captureTargetSha: preHandoffReleaseSha },
    )).toThrow(new RegExp(`pre-DDL capture target SHA ${migrationOriginSha} does not match the verified Training marker-chain SHA ${preHandoffReleaseSha}`));
  });

  it("binds V3 recovery to the captured migration release within the origin-to-candidate ancestry", () => {
    const currentCandidateSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const migrationReleaseSha = execFileSync("git", ["rev-parse", "HEAD~1"], { encoding: "utf8" }).trim();
    const migrationOriginSha = execFileSync("git", ["rev-parse", "HEAD~2"], { encoding: "utf8" }).trim();
    const record = capturePreviousAppProvenance({ container: container(), databaseReport, targetSha: migrationReleaseSha });
    const marker = {
      schemaVersion: 3,
      manifestId: "training-session-context-v1",
      releaseSha: migrationReleaseSha,
      migrationOriginSha,
      state: "app-ready",
    };

    expect(verifyPreviousAppProvenanceForSchemaHandoff(record, {
      candidateSha: currentCandidateSha, marker, captureTargetSha: migrationReleaseSha,
    }))
      .toEqual({ verified: true, schemaReleaseSha: migrationOriginSha, candidateSha: currentCandidateSha });
    const outOfLineageRecord = capturePreviousAppProvenance({
      container: container(), databaseReport, targetSha: "f".repeat(40),
    });
    expect(() => verifyPreviousAppProvenanceForSchemaHandoff(outOfLineageRecord, {
      candidateSha: currentCandidateSha,
      marker: { ...marker, releaseSha: migrationReleaseSha },
      captureTargetSha: "f".repeat(40),
    })).toThrow(/outside the verified schema-origin to current-candidate ancestry/);
  });

  it("accepts only an explicit read-only compatibility snapshot that cannot satisfy writer drain", () => {
    const snapshot = {
      ...databaseReport,
      writerDrain: {
        schemaVersion: 1,
        observerPid: 1,
        observerApplicationName: "bodycast-production-preflight",
        identityPolicy: "no-other-client-backends",
        observedAt: "2026-10-09T20:00:00.000Z",
        activeClientBackends: [],
        topology: {
          schemaVersion: 1,
          contract: PREVIOUS_APP_COMPATIBILITY_SNAPSHOT_CONTRACT,
          ready: false,
          blockers: ["writer drain is not asserted by a previous-app compatibility snapshot"],
        },
      },
    };
    expect(assertPreviousAppCompatibilitySnapshot(snapshot)).toBe(true);
    expect(evaluateProductionWriterDrain(snapshot).ready).toBe(false);
    expect(() => assertPreviousAppCompatibilitySnapshot({
      ...snapshot,
      writerDrain: { ...snapshot.writerDrain, topology: { ...snapshot.writerDrain.topology, ready: true } },
    })).toThrow(/explicit non-admission compatibility snapshot contract/);
    expect(() => assertPreviousAppCompatibilitySnapshot({
      ...snapshot,
      writerDrain: { ...snapshot.writerDrain, topology: { ...snapshot.writerDrain.topology, blockers: [] } },
    })).toThrow(/explicit non-admission compatibility snapshot contract/);
    expect(() => assertPreviousAppCompatibilitySnapshot({ ...databaseReport })).toThrow(/explicit non-admission compatibility snapshot contract/);
  });

  it("preserves strict exact-SHA provenance for labeled releases", () => {
    const record = capturePreviousAppProvenance({
      container: container({ "org.bodycast.release-sha": "1".repeat(40) }), databaseReport, targetSha,
    });
    expect(record.provenanceKind).toBe(SHA_PREVIOUS_APP_PROVENANCE);
    expect(record.previousSha).toBe("1".repeat(40));
    expect(record.previousImageId).toBe(container().Image);
    expect(record.previousRuntimeConfigDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(() => capturePreviousAppProvenance({
      container: container({ "org.bodycast.release-sha": "unknown" }), databaseReport, targetSha,
    })).toThrow(/unknown previous-app release label requires a verified durable cutback receipt/);
  });

  it("binds refreshed captures to a fixed attempt-specific rollback image pin and the still-running exact container", () => {
    const running = { ...container({ "org.bodycast.release-sha": "1".repeat(40) }), State: { Status: "running", Health: { Status: "healthy" } } };
    const pin = "bodycast-app:rollback-preflight-38002000010-1";
    const record = capturePreviousAppProvenance({ container: running, databaseReport, targetSha, imagePin: pin });
    const serialized = serializePreviousAppProvenance(record);
    const parsed = parsePreviousAppProvenance(serialized);

    expect(parsed).toMatchObject({ schemaVersion: 3, previousImagePin: pin, previousImageId: running.Image });
    expect(previousAppImagePin(parsed)).toBe(pin);
    expect(verifyPreviousAppCaptureMatchesLiveContainer(parsed, running)).toBe(true);
    const binding = previousAppProvenanceBinding(parsed);
    expect(binding.previousImagePin).toBe(pin);
    expect(() => verifyPreviousAppCaptureMatchesLiveContainer(parsed, { ...running, Id: "c".repeat(64) }))
      .toThrow(/live previous app changed/);
    expect(() => capturePreviousAppProvenance({ container: running, databaseReport, targetSha, imagePin: "bodycast-app:latest" }))
      .toThrow(/fixed attempt-bound image pin/);
    expect(() => parsePreviousAppProvenance(serialized.replace(pin, "bodycast-app:rollback")))
      .toThrow(/Attempt-bound previous-app image pin is malformed/);
  });

  it("admits an explicit unknown release label only from a versioned receipt matching the exact live app and DB", () => {
    const legacyContainer = container({ "org.bodycast.release-sha": "unknown" });
    expect(() => capturePreviousAppProvenance({ container: legacyContainer, databaseReport, targetSha }))
      .toThrow(/verified durable cutback receipt/);
    const receipt = createVerifiedCutbackReceipt({
      container: legacyContainer, databaseReport, cutbackRunId: "38023000000", cutbackRunAttempt: 1,
      releaseSha: targetSha, sourceMarkerDigest: "f".repeat(64), completedAt: "2026-10-09T20:00:00.000Z",
    });
    expect(receipt.schemaVersion).toBe(1);
    expect(validateVerifiedCutbackReceipt(receipt, { container: legacyContainer, databaseReport })).toBe(true);
    const record = capturePreviousAppProvenance({ container: legacyContainer, databaseReport, targetSha, cutbackReceipt: receipt });
    expect(record).toMatchObject({ provenanceKind: CUTBACK_LEGACY_PREVIOUS_APP_PROVENANCE, previousSha: "unavailable",
      previousImageId: legacyContainer.Image, previousContainerId: legacyContainer.Id });
    expect(() => validateVerifiedCutbackReceipt({ ...receipt, previousImageId: `sha256:${"1".repeat(64)}` },
      { container: legacyContainer, databaseReport })).toThrow(/receipt digest is invalid/);
    expect(() => capturePreviousAppProvenance({ container: { ...legacyContainer, Image: `sha256:${"1".repeat(64)}` },
      databaseReport, targetSha, cutbackReceipt: receipt })).toThrow(/image, container, runtime configuration, or health differs/);
    expect(() => capturePreviousAppProvenance({ container: legacyContainer, databaseReport: { ...databaseReport,
      migrations: [{ ...migrations[0], checksum: "9".repeat(64) }] }, targetSha, cutbackReceipt: receipt }))
      .toThrow(/identity, schema, or migration history differs/);
  });

  it.skipIf(process.platform === "win32")("durably stores versioned no-overwrite cutback receipts and selects only the exact live app/database binding", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "bodycast-cutback-receipt-"));
    const gitDir = path.join(tempRoot, ".git");
    await mkdir(gitDir);
    try {
      const legacyContainer = container({ "org.bodycast.release-sha": "unknown" });
      const first = createVerifiedCutbackReceipt({ container: legacyContainer, databaseReport, cutbackRunId: "38023000000",
        cutbackRunAttempt: 1, releaseSha: targetSha, sourceMarkerDigest: "f".repeat(64), completedAt: "2026-10-09T20:00:00.000Z" });
      const firstPath = await persistVerifiedCutbackReceipt(gitDir, first);
      expect(firstPath).toContain("bodycast-production-cutback-receipts");
      expect(await readVerifiedCutbackReceiptFromGitDir(gitDir, { container: legacyContainer, databaseReport })).toEqual(first);
      await expect(persistVerifiedCutbackReceipt(gitDir, first)).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readVerifiedCutbackReceiptFromGitDir(gitDir, {
        container: legacyContainer,
        databaseReport: { ...databaseReport, migrations: [{ ...migrations[0], checksum: "8".repeat(64) }] },
      })).toBeNull();

      const second = createVerifiedCutbackReceipt({ container: legacyContainer, databaseReport, cutbackRunId: "38023000001",
        cutbackRunAttempt: 1, releaseSha: targetSha, sourceMarkerDigest: "e".repeat(64), completedAt: "2026-10-09T20:01:00.000Z" });
      await persistVerifiedCutbackReceipt(gitDir, second);
      await expect(readVerifiedCutbackReceiptFromGitDir(gitDir, { container: legacyContainer, databaseReport }))
        .rejects.toThrow(/Multiple durable cutback receipts match/);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("captures a genuinely unlabeled legacy image without inventing a source SHA", () => {
    const record = capturePreviousAppProvenance({ container: container(), databaseReport, targetSha });
    expect(record.provenanceKind).toBe(LEGACY_PREVIOUS_APP_PROVENANCE);
    expect(record.previousSha).toBe("unavailable");
    expect(record.previousImageId).toBe(`sha256:${"e".repeat(64)}`);
    expect(record.previousContainerId).toBe("d".repeat(64));
    expect(record.previousHealth).toBe("healthy");
    const parsed = parsePreviousAppProvenance(serializePreviousAppProvenance(record));
    expect(serializePreviousAppProvenance(record)).not.toContain("secret");
    expect(parsed).toEqual(record);
    expect(verifyPreviousAppCaptureMatchesPreflight(parsed, preflightResult, targetSha).verified).toBe(true);
    const signedResult = { ...preflightResult, previousAppProvenance: previousAppProvenanceBinding(parsed) };
    expect(assertPreviousAppProvenanceBoundToPreflight(parsed, signedResult).verified).toBe(true);
    expect(() => assertPreviousAppProvenanceBoundToPreflight(parsed, {
      ...signedResult, previousAppProvenance: { ...signedResult.previousAppProvenance, previousImageId: `sha256:${"1".repeat(64)}` },
    })).toThrow(/owner-signed preflight binding/);
    expect(() => verifyPreviousAppCaptureMatchesPreflight(parsed,
      { ...preflightResult, migrations: [{ ...migrations[0], checksum: "f".repeat(64) }] }, targetSha))
      .toThrow(/changed before the signed preflight/);
  });

  it("rejects stale pre-maintenance evidence when DB identity, schema, migration ledger, or prior app changed", () => {
    const logicalDataFingerprint = "f".repeat(64);
    const observedAt = new Date().toISOString();
    const capturedDatabase = { ...databaseReport, logicalDataFingerprint };
    const captured = capturePreviousAppProvenance({ container: container({ "org.bodycast.release-sha": "1".repeat(40) }),
      databaseReport: capturedDatabase, targetSha });
    const preflight = {
      ...capturedDatabase,
      readyForPreMaintenance: true,
      readyForOwnerAuthorization: false,
      blockers: [],
      pendingExactlyExpected: true,
      writerDrain: {
        schemaVersion: 1, observerPid: 1, observerApplicationName: "bodycast-production-preflight",
        identityPolicy: "no-other-client-backends", observedAt, activeClientBackends: [],
        topology: {
          schemaVersion: 1, contract: PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT, ready: true, blockers: [], observedAt,
          app: { name: "bodycast-app-prod", containerId: captured.previousContainerId, imageId: captured.previousImageId,
            state: "running", health: "healthy", restartPolicy: "unless-stopped", releaseSha: "1".repeat(40), role: "owner" },
          database: { name: "bodycast-db-prod", containerId: "2".repeat(64), state: "running", health: "healthy",
            publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
          backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-app-prod", "bodycast-db-prod"] },
          caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
          routeFile: { verified: true, servingResponse: true, maintenanceResponse: false,
            containsReverseProxy: true, sha256: "3".repeat(64) },
        },
      },
    };
    expect(verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured, capturedDatabase, preflight, targetSha).verified).toBe(true);
    expect(() => verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured,
      { ...capturedDatabase, objects: [{ ...objects[0], signature: "changed schema" }] }, preflight, targetSha))
      .toThrow(/identity, schema, or migration state changed/);
    expect(() => verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured,
      { ...capturedDatabase, migrations: [{ ...migrations[0], checksum: "9".repeat(64) }] }, preflight, targetSha))
      .toThrow(/identity, schema, or migration state changed/);
    expect(() => verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured, capturedDatabase,
      { ...preflight, logicalDataFingerprint: "malformed" }, targetSha)).toThrow(/incomplete, stale, or unexpectedly authorizing/);
    const changedApp = structuredClone(preflight);
    changedApp.writerDrain.topology.app.containerId = "a".repeat(64);
    expect(() => verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured, capturedDatabase, changedApp, targetSha))
      .toThrow(/prior app changed/);
    expect(() => verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured, capturedDatabase,
      { ...preflight, readyForOwnerAuthorization: true }, targetSha)).toThrow(/unexpectedly authorizing/);
    expect(() => verifyPreviousAppCaptureMatchesPreMaintenanceSnapshot(captured, capturedDatabase, preflight, targetSha,
      { now: Date.parse(observedAt) + 30_001, maxAgeMs: 30_000 })).toThrow(/incomplete, stale, or unexpectedly authorizing/);
  });

  it("requires exact restored schema, Prisma history, data readability, and signed preflight binding for legacy compatibility", () => {
    const record = capturePreviousAppProvenance({ container: container(), databaseReport, targetSha });
    const restoredReport = { identity: { ...identity, database: "bodycast_cutback_stage", databaseOid: 20480 }, migrations, objects,
      logicalDataFingerprint: databaseReport.logicalDataFingerprint, programlessSessionCount: 0 };
    const restoreResult = { verified: true, postflightReady: true, readability: rowCounts,
      logicalDataFingerprint: databaseReport.logicalDataFingerprint, postSchemaDigest: "8".repeat(64) };
    const readabilityReport = { migrationHistory: migrations, readability: rowCounts,
      logicalDataFingerprint: databaseReport.logicalDataFingerprint };
    const result = verifyLegacyPreviousAppRestoredCompatibility({
      record, targetSha, preflightResult, preflightResultDigest: canonicalSha256(preflightResult), contextVerified: true,
      restoredReport, restoreResult, readabilityReport,
    });
    expect(result).toMatchObject({ verified: true, provenanceKind: LEGACY_PREVIOUS_APP_PROVENANCE, restoredMigrationCount: 1 });
    const signedResult = { ...preflightResult, previousAppProvenance: previousAppProvenanceBinding(record) };
    const cutbackArguments = {
      recordText: serializePreviousAppProvenance(record), targetSha, contextVerified: true,
      preflightResultDigest: canonicalSha256(signedResult), preflightResult: signedResult,
      restoredReport, restoreResult, readabilityReport,
    };
    expect(verifyPreviousAppMigrationCompatibility(cutbackArguments))
      .toMatchObject({ verified: true, provenanceKind: LEGACY_PREVIOUS_APP_PROVENANCE });
    const substitutedSignedResult = { ...signedResult,
      previousAppProvenance: { ...signedResult.previousAppProvenance, recordDigest: "9".repeat(64) } };
    expect(() => verifyPreviousAppMigrationCompatibility({ ...cutbackArguments,
      preflightResultDigest: canonicalSha256(substitutedSignedResult), preflightResult: substitutedSignedResult,
    })).toThrow(/owner-signed preflight binding/);
    expect(() => verifyLegacyPreviousAppRestoredCompatibility({
      record, targetSha, preflightResult, preflightResultDigest: canonicalSha256(preflightResult), contextVerified: false,
      restoredReport, restoreResult, readabilityReport,
    })).toThrow(/owner-signed preflight result/);
    expect(() => verifyLegacyPreviousAppRestoredCompatibility({
      record, targetSha, preflightResult, preflightResultDigest: canonicalSha256(preflightResult), contextVerified: true,
      restoredReport: { ...restoredReport, migrations: [] }, restoreResult, readabilityReport,
    })).toThrow(/incompatible/);
    expect(() => verifyLegacyPreviousAppRestoredCompatibility({
      record, targetSha, preflightResult, preflightResultDigest: canonicalSha256(preflightResult), contextVerified: true,
      restoredReport, restoreResult, readabilityReport: { ...readabilityReport, readability: { ...rowCounts, Workout: { rowCount: 5 } } },
    })).toThrow(/data differs/);
  });

  it("blocks cutback to an uncertified exact app SHA when restored rows are programless", async () => {
    const repositoryPath = await mkdtemp(path.join(os.tmpdir(), "bodycast-rollback-app-capability-"));
    try {
      const migrationDirectory = path.join(repositoryPath, "prisma", "migrations", "20261001_baseline");
      await mkdir(migrationDirectory, { recursive: true });
      const migrationSql = "-- exact rollback fixture migration\n";
      await writeFile(path.join(migrationDirectory, "migration.sql"), migrationSql);
      execFileSync("git", ["init", "--quiet", repositoryPath]);
      execFileSync("git", ["-C", repositoryPath, "add", "."]);
      execFileSync("git", ["-C", repositoryPath, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
        "commit", "--quiet", "-m", "nullable-incompatible prior app"]);
      const oldSha = execFileSync("git", ["-C", repositoryPath, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      await mkdir(path.join(repositoryPath, "scripts"), { recursive: true });
      await writeFile(path.join(repositoryPath, "scripts/production-app-capabilities.json"),
        JSON.stringify({ schemaVersion: 1, capabilities: ["programless-strength-sessions-v1"] }));
      execFileSync("git", ["-C", repositoryPath, "add", "scripts/production-app-capabilities.json"]);
      execFileSync("git", ["-C", repositoryPath, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
        "commit", "--quiet", "-m", "certify nullable-session reader"]);
      const compatibleSha = execFileSync("git", ["-C", repositoryPath, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      const migrationHistory = [{ ...migrations[0], checksum: createHash("sha256").update(migrationSql).digest("hex") }];
      const dataReport = { ...databaseReport, migrations: migrationHistory, programlessSessionCount: 1 };
      const restoredReport = { identity: { ...identity, database: "bodycast_cutback_stage", databaseOid: 20480 },
        migrations: migrationHistory, objects, logicalDataFingerprint: dataReport.logicalDataFingerprint, programlessSessionCount: 1 };
      const restoreResult = { verified: true, postflightReady: true, readability: rowCounts,
        logicalDataFingerprint: dataReport.logicalDataFingerprint, postSchemaDigest: "8".repeat(64) };
      const readabilityReport = { migrationHistory, readability: rowCounts, logicalDataFingerprint: dataReport.logicalDataFingerprint };
      const verifyCapture = (releaseSha) => {
        const record = capturePreviousAppProvenance({
          container: container({ "org.bodycast.release-sha": releaseSha }), databaseReport: dataReport, targetSha,
        });
        const signedPreflight = { ...preflightResult, migrations: migrationHistory, programlessSessionCount: 1,
          previousAppProvenance: previousAppProvenanceBinding(record) };
        return verifyPreviousAppMigrationCompatibility({
          recordText: serializePreviousAppProvenance(record), targetSha, contextVerified: true,
          preflightResultDigest: canonicalSha256(signedPreflight), preflightResult: signedPreflight,
          restoredReport, restoreResult, readabilityReport, repositoryPath,
        });
      };
      expect(() => verifyCapture(oldSha)).toThrow(/no immutable BodyCast capability contract|not certified to read existing programless strength sessions/);
      expect(verifyCapture(compatibleSha)).toMatchObject({ verified: true, provenanceKind: SHA_PREVIOUS_APP_PROVENANCE });
    } finally {
      await rm(repositoryPath, { recursive: true, force: true });
    }
  });

  it("carries the immutable previous-image identity into the signed preflight evidence", () => {
    const imagePin = "bodycast-app:rollback-preflight-1001-1";
    const legacyBinding = previousAppProvenanceBinding(capturePreviousAppProvenance({ container: container(), databaseReport, targetSha }));
    expect(legacyBinding.schemaVersion).toBe(2);
    expect(validatePreviousAppProvenanceBinding(legacyBinding)).toBe(true);
    const runningContainer = { ...container(), State: { Status: "running", Health: { Status: "healthy" } } };
    const record = capturePreviousAppProvenance({ container: runningContainer, databaseReport, targetSha, imagePin });
    const binding = previousAppProvenanceBinding(record);
    const topology = {
      schemaVersion: 1, contract: PRODUCTION_WRITER_TOPOLOGY_CONTRACT, ready: true, blockers: [], observedAt: "2026-10-09T20:00:00.000Z",
      app: { name: "bodycast-app-prod", state: "absent", restartPolicy: null },
      database: { name: "bodycast-db-prod", state: "running", health: "healthy", publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
      backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-db-prod"] },
      caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
      routeFile: { verified: true, maintenanceResponse: true, containsReverseProxy: false, sha256: "d".repeat(64) },
    };
    const rawReport = { identity, logicalDataFingerprint: databaseReport.logicalDataFingerprint, writerDrain: {
      schemaVersion: 1, observerPid: 1, observerApplicationName: "bodycast-production-preflight",
      identityPolicy: "no-other-client-backends", activeClientBackends: [], observedAt: "2026-10-09T20:00:00.000Z", topology,
    } };
    const result = {
      ...preflightResult, manifestId: "active-energy-unified-v2", pending: ["20261002_pending"], writerDrainReady: true,
      writerDrainDigest: canonicalSha256(rawReport.writerDrain), previousAppProvenance: binding,
    };
    const evidence = createPreflightEvidence({ rawReport, preflightResult: result,
      restoreResult: { verified: true, postflightReady: true, postSchemaDigest: "e".repeat(64),
        logicalDataFingerprint: databaseReport.logicalDataFingerprint },
      snapshotStartedAt: "2026-10-09T20:00:00.000Z", backupBytes: Buffer.from("encrypted backup"),
      context: { workflowRunId: "1001", workflowRunAttempt: 1, releaseSha: targetSha, manifestId: "active-energy-unified-v2" },
    });
    expect(evidence.previousAppProvenance).toEqual(binding);
    expect(evidence.previousAppProvenance).toMatchObject({ schemaVersion: 3, previousImagePin: imagePin });
    expect(evidence.preflightResultDigest).toBe(canonicalSha256(result));
    expect(() => createPreflightEvidence({ rawReport, preflightResult: { ...result, previousAppProvenance: undefined },
      restoreResult: { verified: true, postflightReady: true, postSchemaDigest: "e".repeat(64),
        logicalDataFingerprint: databaseReport.logicalDataFingerprint },
      snapshotStartedAt: "2026-10-09T20:00:00.000Z", backupBytes: Buffer.from("encrypted backup"),
      context: { workflowRunId: "1001", workflowRunAttempt: 1, releaseSha: targetSha, manifestId: "active-energy-unified-v2" },
    })).toThrow(/Versioned previous-app identity/);
    expect(() => validatePreviousAppProvenanceBinding({ ...binding, previousImagePin: "bodycast-app:rollback" })).toThrow(/image pin/);
    expect(() => validatePreviousAppProvenanceBinding({ ...binding, schemaVersion: 4 })).toThrow(/unsupported schema/);
    expect(() => validatePreviousAppProvenanceBinding({ ...binding, unexpected: "field" })).toThrow(/malformed/);
  });

  it("fails closed when image/container identity, health, or migration/schema evidence is missing", () => {
    expect(() => capturePreviousAppProvenance({ container: { ...container(), Image: "bodycast-app:latest" }, databaseReport, targetSha })).toThrow(/immutable container or image/);
    expect(() => capturePreviousAppProvenance({ container: { ...container(), State: { Health: { Status: "unhealthy" } } }, databaseReport, targetSha })).toThrow(/not positively health-checked/);
    expect(() => capturePreviousAppProvenance({ container: container(), databaseReport: { ...databaseReport, migrations: [] }, targetSha })).toThrow(/database compatibility evidence/);
    expect(() => previousAppDatabaseCompatibilityDigests({ ...databaseReport, objects: [] })).toThrow(/schema inventory/);
    expect(() => previousAppDatabaseCompatibilityDigests({ ...databaseReport, migrations: [{ ...migrations[0], finishedAt: null }] })).toThrow(/migration history/);
  });

  it("recreates only the captured image/runtime with a new healthy container for both legacy and labeled provenance", () => {
    for (const [labels, expectedLabel, kind] of [
      [{}, "unknown", LEGACY_PREVIOUS_APP_PROVENANCE],
      [{ "org.bodycast.release-sha": "1".repeat(40) }, "1".repeat(40), SHA_PREVIOUS_APP_PROVENANCE],
    ]) {
      const capturedContainer = container(labels);
      const record = capturePreviousAppProvenance({ container: capturedContainer, databaseReport, targetSha });
      expect(record.provenanceKind).toBe(kind);
      const recreated = structuredClone(capturedContainer);
      recreated.Id = "f".repeat(64);
      recreated.Config.Labels = { "org.bodycast.release-sha": expectedLabel };
      expect(verifyRecreatedPreviousAppRuntime({ recordText: serializePreviousAppProvenance(record), container: recreated }))
        .toMatchObject({ verified: true, provenanceKind: kind, imageId: capturedContainer.Image, containerId: recreated.Id, health: "healthy" });
      for (const invalid of [
        { ...recreated, Id: capturedContainer.Id },
        { ...recreated, Image: `sha256:${"9".repeat(64)}` },
        { ...recreated, State: { Health: { Status: "starting" } } },
        { ...recreated, Config: { ...recreated.Config, Labels: { "org.bodycast.release-sha": "f".repeat(40) } } },
        { ...recreated, Config: { ...recreated.Config, Env: [...recreated.Config.Env, "NEW_RUNTIME_VALUE=changed"] } },
      ]) expect(() => verifyRecreatedPreviousAppRuntime({ recordText: serializePreviousAppProvenance(record), container: invalid })).toThrow();
    }
  });
});
