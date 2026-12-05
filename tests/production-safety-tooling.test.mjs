import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createEncryptedPostgresBackup } from "../scripts/backup-postgres.mjs";
import {
  decodeBackupKey,
  decryptBackupToWritable,
  encryptBackupStream,
} from "../scripts/production-backup-envelope.mjs";
import {
  evaluateProductionPreflight,
  EXPECTED_MIGRATION_OBJECTS,
  EXPECTED_PENDING_MIGRATIONS,
  verifyRestoredBackup,
} from "../scripts/production-migration-preflight.mjs";
import { ACTIVE_ENERGY_UNIFIED_MANIFEST, AUTH_MULTIUSER_MANIFEST, DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST, STAGE_02_MANIFEST, TRAINING_MUTATION_LEDGER_MANIFEST, TRAINING_SESSION_CONTEXT_MANIFEST, V4_REPUBLICATION_MANIFEST } from "../scripts/production-migration-manifests.mjs";
import { PRODUCTION_WRITER_TOPOLOGY_CONTRACT } from "../scripts/production-writer-drain.mjs";
import { getExpectedSchemaObjectNames, renderProductionDbPreflightSql } from "../scripts/production-db-preflight.mjs";
import {
  isDisposableNonProductionTarget,
  isLocalDockerEndpoint,
  isProductionLikeName,
  dockerTargetSelection,
  verifyEncryptedBackupOnDisposableTarget,
} from "../scripts/verify-postgres-restore.mjs";
import { filterKnownHostRecords } from "../scripts/filter-ssh-known-hosts.mjs";
import { assertPostgresClientCompatibility } from "../scripts/postgres-client-versions.mjs";
import {
  assertPinnedPostgresImage,
  PINNED_POSTGRES_IMAGE,
  digestEncryptedPostgresBackupSchema,
  restoreEncryptedPostgresBackup,
  runSchemaDigestFromEnvironment,
  runRestoreFromEnvironment,
} from "../scripts/restore-encrypted-postgres-backup.mjs";
import { schemaDumpSha256, SCHEMA_DIGEST_CONTRACT } from "../scripts/production-v4-schema-digest.mjs";

describe("encrypted PostgreSQL restore diagnostics", () => {
  it("reports pg_restore stderr and exit code when it closes stdin (EPIPE is secondary)", async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), "bodycast-restore-diagnostics-"));
    const archive = path.join(scratch, "synthetic.pgdump.enc");
    const key = Buffer.alloc(32, 19);
    try {
      await encryptBackupStream(Readable.from([Buffer.alloc(256 * 1024, 7)]), archive, key);
      const childScript = [
        "process.stdin.once('data', () => {",
        "  process.stderr.write('pg_restore: error: deliberate restore diagnostic\\n');",
        "  process.stdin.destroy();",
        "  process.exitCode = 7;",
        "});",
      ].join("\n");
      const logged = [];
      await expect(restoreEncryptedPostgresBackup({
        inputPath: archive,
        key,
        command: process.execPath,
        args: ["-e", childScript],
        env: { ...process.env, DATABASE_URL: "postgresql://user:password@host/db", PGPASSWORD: "password" },
        redactValues: ["password", "postgresql://user:password@host/db"],
        log: (message) => logged.push(message),
      })).rejects.toMatchObject({ exitCode: 7 });
      expect(logged.join("\n")).toContain("pg_restore failed with exit code 7");
      expect(logged.join("\n")).toContain("pg_restore: error: deliberate restore diagnostic");
      expect(logged.join("\n")).toContain("EPIPE");
      expect(logged.join("\n")).not.toContain("postgresql://user:password@host/db");
      expect(logged.join("\n")).not.toContain("password");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});

describe("encrypted PostgreSQL backup schema digest", () => {
  const schemaDump = Buffer.from([
    "-- PostgreSQL database dump", "", `\\restrict ${"A".repeat(63)}`, "",
    "-- Dumped from database version 17.11", "-- Dumped by pg_dump version 17.11",
    "SET statement_timeout = 0;", "CREATE TABLE public.sample (id integer PRIMARY KEY);", "",
    `\\unrestrict ${"A".repeat(63)}`, "",
  ].join("\n"));

  async function encryptedFixture(directory) {
    const archive = path.join(directory, "schema-only.pgdump.enc");
    const key = Buffer.alloc(32, 27);
    await encryptBackupStream(Readable.from([Buffer.from("synthetic custom archive bytes")]), archive, key);
    return { archive, key };
  }

  it("streams the decrypted archive into offline pg_restore and hashes validated schema output", async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), "bodycast-archive-schema-digest-"));
    try {
      const { archive, key } = await encryptedFixture(scratch);
      const script = [
        "let bytes = 0;",
        "process.stdin.on('data', (chunk) => { bytes += chunk.length; });",
        `process.stdin.on('end', () => process.stdout.write(bytes > 0 ? ${JSON.stringify(schemaDump.toString("utf8"))} : ''));`,
      ].join("\n");
      const actual = await digestEncryptedPostgresBackupSchema({
        inputPath: archive,
        key,
        command: process.execPath,
        args: ["-e", script],
        env: {},
        log: () => {},
      });
      expect(actual).toBe(schemaDumpSha256(schemaDump));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("authenticates the full encrypted archive when schema-only pg_restore closes stdin early", async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), "bodycast-archive-schema-early-close-"));
    const key = Buffer.alloc(32, 41);
    const archive = path.join(scratch, "large-data-archive.pgdump.enc");
    const tamperedArchive = path.join(scratch, "large-data-archive-tampered.pgdump.enc");
    const payload = Buffer.alloc(4 * 1024 * 1024, 73);
    const logged = [];
    try {
      await encryptBackupStream(Readable.from([payload]), archive, key);
      const tampered = await readFile(archive);
      tampered[tampered.length - 1] ^= 1;
      await writeFile(tamperedArchive, tampered, { flag: "wx", mode: 0o600 });

      const earlyClose = [
        "process.stdin.once('data', () => {",
        `  process.stdout.write(${JSON.stringify(schemaDump.toString("utf8"))}, () => {`,
        "    process.stdin.destroy();",
        "    process.exit(0);",
        "  });",
        "});",
      ].join("\n");
      const actual = await digestEncryptedPostgresBackupSchema({
        inputPath: archive,
        key,
        command: process.execPath,
        args: ["-e", earlyClose],
        env: {},
        log: (message) => logged.push(message),
      });
      expect(actual).toBe(schemaDumpSha256(schemaDump));
      expect(logged.join("\n")).toContain("remaining encrypted archive was fully consumed and authenticated");

      await expect(digestEncryptedPostgresBackupSchema({
        inputPath: tamperedArchive,
        key,
        command: process.execPath,
        args: ["-e", earlyClose],
        env: {},
        log: () => {},
      })).rejects.toThrow("Backup decryption/streaming failed");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("fails closed on malformed schema output and nonzero pg_restore status", async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), "bodycast-archive-schema-failure-"));
    try {
      const { archive, key } = await encryptedFixture(scratch);
      const malformed = `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('not a pg_dump schema\\n'));`;
      await expect(digestEncryptedPostgresBackupSchema({ inputPath: archive, key, command: process.execPath,
        args: ["-e", malformed], env: {}, log: () => {} })).rejects.toThrow("pg_dump restrict marker");
      const failed = `process.stdin.resume(); process.stdin.on('end', () => { process.stderr.write('private failure detail\\n'); process.exitCode = 9; });`;
      await expect(digestEncryptedPostgresBackupSchema({ inputPath: archive, key, command: process.execPath,
        args: ["-e", failed], env: { API_TOKEN: "private failure detail" }, redactValues: ["private failure detail"],
        log: () => {} })).rejects.toMatchObject({ exitCode: 9 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("pins the schema digest command to the checked-in helper and offline approved image", async () => {
    const helperBytes = await readFile(new URL("../scripts/production-v4-schema-digest.mjs", import.meta.url));
    const env = {
      BACKUP_FILE: "synthetic.pgdump.enc",
      PRODUCTION_BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString("base64"),
      POSTGRES_IMAGE: PINNED_POSTGRES_IMAGE,
      SCHEMA_DIGEST_CONTRACT,
      SCHEMA_DIGEST_HELPER_SHA256: createHash("sha256").update(helperBytes).digest("hex"),
    };
    const calls = [];
    const result = await runSchemaDigestFromEnvironment({ env, digestBackupSchema: async (options) => {
      calls.push(options);
      return "a".repeat(64);
    } });
    expect(result).toBe("a".repeat(64));
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual([
      "run", "--rm", "--interactive", "--network", "none", "--entrypoint", "pg_restore", PINNED_POSTGRES_IMAGE,
      "--schema-only", "--no-owner", "--no-privileges", "--file=-",
    ]);
    await expect(runSchemaDigestFromEnvironment({ env: { ...env, SCHEMA_DIGEST_HELPER_SHA256: "0".repeat(64) },
      digestBackupSchema: async () => { throw new Error("must not invoke"); } })).rejects.toThrow("exact checked-in helper");
    await expect(runSchemaDigestFromEnvironment({ env: { ...env, SCHEMA_DIGEST_CONTRACT: "wrong-contract" },
      digestBackupSchema: async () => { throw new Error("must not invoke"); } })).rejects.toThrow("approved schema digest contract");
  });
});

describe("encrypted PostgreSQL restore image authorization", () => {
  const baseEnvironment = {
    BACKUP_FILE: "synthetic.pgdump.enc",
    PRODUCTION_BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
    DATABASE_URL: "postgresql://restore:secret@127.0.0.1/bodycast_restore",
    PGPASSWORD: "secret",
  };

  it("accepts and passes only the exact approved Docker Hub digest", async () => {
    expect(assertPinnedPostgresImage(PINNED_POSTGRES_IMAGE)).toBe(PINNED_POSTGRES_IMAGE);
    const calls = [];
    await runRestoreFromEnvironment({
      env: { ...baseEnvironment, POSTGRES_IMAGE: PINNED_POSTGRES_IMAGE },
      restore: async (options) => calls.push(options),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toContain(PINNED_POSTGRES_IMAGE);
  });

  it.each([
    ["different valid digest", "docker.io/library/postgres@sha256:" + "a".repeat(64)],
    ["different registry", "public.ecr.aws/docker/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24"],
    ["mutable tag", "docker.io/library/postgres:17.11"],
    ["missing image", undefined],
  ])("blocks %s before invoking the restore command", async (_case, image) => {
    let restoreCalls = 0;
    await expect(runRestoreFromEnvironment({
      env: { ...baseEnvironment, POSTGRES_IMAGE: image, PRODUCTION_BACKUP_ENCRYPTION_KEY: "invalid-key" },
      restore: async () => { restoreCalls += 1; },
    })).rejects.toThrow("POSTGRES_IMAGE must equal the approved pinned image");
    expect(restoreCalls).toBe(0);
  });
});

describe("PostgreSQL backup client compatibility", () => {
  it("accepts matching majors even when patch versions differ", () => {
    expect(assertPostgresClientCompatibility(
      "pg_dump (PostgreSQL) 17.5",
      "pg_restore (PostgreSQL) 17.11",
    )).toEqual({ pgDumpMajor: 17, pgRestoreMajor: 17 });
  });

  it("rejects an older restore client before attempting restore", () => {
    expect(() => assertPostgresClientCompatibility(
      "pg_dump (PostgreSQL) 17.11",
      "pg_restore (PostgreSQL) 16.10",
    )).toThrow("pg_restore major 16 is older than pg_dump major 17");
  });

  it("rejects missing or unparseable client versions", () => {
    expect(() => assertPostgresClientCompatibility("unknown", "pg_restore (PostgreSQL) 17.11"))
      .toThrow("Could not parse pg_dump PostgreSQL version");
  });
});

function preflightFixture(migrationDirectories) {
  const stage02Checksums = new Map(STAGE_02_MANIFEST.migrations.map(({ name, sha256 }) => [name, sha256]));
  const appliedMigrations = migrationDirectories.filter((name) => !EXPECTED_PENDING_MIGRATIONS.includes(name));
  const now = new Date().toISOString();
  return {
    identity: { database: "bodycast", databaseOid: 16384, clusterSystemIdentifier: "7419276301947620311", role: "bodycast", serverVersion: "17.0", serverAddress: "172.20.0.2", serverPort: 5432 },
    logicalDataFingerprint: "d".repeat(64),
    profileOneExists: true,
    migrations: appliedMigrations.map((name) => ({
      name,
      checksum: stage02Checksums.get(name) ?? "a".repeat(64),
      startedAt: "2026-09-01T00:00:00.000Z",
      finishedAt: "2026-09-01T00:00:01.000Z",
      rolledBackAt: null,
      hasLogs: false,
      logsFingerprint: "d41d8cd98f00b204e9800998ecf8427e",
    })),
    objects: getExpectedSchemaObjectNames().map((name) => ({
      name,
      present: EXPECTED_MIGRATION_OBJECTS.includes(name) || ACTIVE_ENERGY_UNIFIED_MANIFEST.requiredObjectsBefore.includes(name),
      kind: name.includes(".") ? "column" : "constraint",
      signature: EXPECTED_MIGRATION_OBJECTS.includes(name)
        ? "reviewed-object-signature"
        : ACTIVE_ENERGY_UNIFIED_MANIFEST.requiredObjectSignatureIncludes[name] ?? null,
    })),
    tables: {
      Workout: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      Profile: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      ModelEpisode: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      ExperimentalSkeletalMuscleDeltaShadow: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      ExperimentalCessationDetrainingShadow: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      PhysiologyV7Lifecycle: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      DailyModelState: { exists: true, estimatedRows: 1, totalBytes: 4096 },
      StrengthDiarySession: { exists: true, estimatedRows: 22, totalBytes: 4096 },
      ExerciseCatalog: { exists: true, estimatedRows: 44, totalBytes: 8192 },
      _prisma_migrations: { exists: true, estimatedRows: 5, totalBytes: 4096 },
    },
    longTransactions: [],
    conflictingLocks: [],
    preparedTransactions: [],
    writerDrain: {
      schemaVersion: 1,
      observerPid: 123,
      observerApplicationName: "bodycast-production-preflight",
      identityPolicy: "no-other-client-backends",
      activeClientBackends: [],
      observedAt: now,
      topology: {
        schemaVersion: 1,
        contract: PRODUCTION_WRITER_TOPOLOGY_CONTRACT,
        ready: true,
        blockers: [],
        observedAt: now,
        app: { name: "bodycast-app-prod", state: "absent", restartPolicy: null },
        database: { name: "bodycast-db-prod", state: "running", health: "healthy", publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
        backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-db-prod"] },
        caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
        routeFile: { verified: true, maintenanceResponse: true, containsReverseProxy: false, sha256: "a".repeat(64) },
      },
    },
  };
}

describe("pinned SSH known_hosts filtering", () => {
  it("keeps only exact fingerprint matches from a mixed scanned key set", () => {
    const fingerprint = `SHA256:${"A".repeat(43)}`;
    const candidates = [
      "release.example ssh-ed25519 AAAA-correct-key",
      "release.example ecdsa-sha2-nistp256 AAAA-unmatched-key",
    ].join("\n");

    const trusted = filterKnownHostRecords(candidates, fingerprint, (_keyType, keyData) => (
      keyData === "AAAA-correct-key" ? fingerprint : `SHA256:${"B".repeat(43)}`
    ));

    expect(trusted).toBe("release.example ssh-ed25519 AAAA-correct-key\n");
    expect(trusted).not.toContain("AAAA-unmatched-key");
  });

  it("fails closed when no scanned record matches the exact fingerprint", () => {
    expect(() => filterKnownHostRecords(
      "release.example ssh-ed25519 AAAA-unmatched-key\n",
      `SHA256:${"A".repeat(43)}`,
      () => `SHA256:${"B".repeat(43)}`,
    )).toThrow("No scanned SSH host key matched");
  });
});

describe("production backup envelope", () => {
  it("encrypts to a restrictive custom envelope and authenticates the complete archive", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-backup-test-"));
    const output = path.join(directory, "backup.pgdump.enc");
    const key = Buffer.alloc(32, 9);
    const source = Buffer.from("custom-format-postgresql-archive\0bytes");
    try {
      const result = await encryptBackupStream(Readable.from([source]), output, key);
      const encrypted = await readFile(output);
      const chunks = [];
      await decryptBackupToWritable(output, new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } }), key);

      expect(result.inputBytes).toBe(source.length);
      expect(encrypted.subarray(0, 8).toString("ascii")).toBe("BCPGDMP1");
      expect(Buffer.concat(chunks)).toEqual(source);
      if (process.platform !== "win32") expect((await stat(output)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a wrong key, tampering, empty input, and malformed key material", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-backup-negative-"));
    const output = path.join(directory, "backup.pgdump.enc");
    const key = Buffer.alloc(32, 3);
    try {
      await expect(encryptBackupStream(Readable.from([]), output, key)).rejects.toThrow("empty");
      await expect(stat(output)).rejects.toThrow();
      await encryptBackupStream(Readable.from([Buffer.from("archive")]), output, key);
      await expect(decryptBackupToWritable(output, new Writable({ write(_chunk, _encoding, callback) { callback(); } }), Buffer.alloc(32, 4))).rejects.toThrow();

      const corrupted = await readFile(output);
      corrupted[corrupted.length - 17] ^= 0x40;
      await writeFile(output, corrupted);
      await expect(decryptBackupToWritable(output, new Writable({ write(_chunk, _encoding, callback) { callback(); } }), key)).rejects.toThrow();
      expect(() => decodeBackupKey("not-a-key")).toThrow("32 bytes");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("production migration preflight evaluator", () => {
  it("keeps the rendered SQL object inventory aligned with the Stage 02 and release manifests", async () => {
    const sql = await readFile(new URL("../scripts/production-db-preflight.sql", import.meta.url), "utf8");
    const rendered = renderProductionDbPreflightSql(sql);
    expect(rendered).toContain(JSON.stringify(getExpectedSchemaObjectNames()));
    expect(rendered).not.toContain("__EXPECTED_SCHEMA_OBJECTS_JSON__");
    expect(getExpectedSchemaObjectNames()).toEqual([...new Set([
      ...EXPECTED_MIGRATION_OBJECTS,
      ...ACTIVE_ENERGY_UNIFIED_MANIFEST.requiredObjectsBefore,
      ...ACTIVE_ENERGY_UNIFIED_MANIFEST.postflightObjects,
      ...V4_REPUBLICATION_MANIFEST.requiredObjectsBefore,
      ...V4_REPUBLICATION_MANIFEST.postflightObjects,
      ...V4_REPUBLICATION_MANIFEST.partialObjects,
      ...DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.requiredObjectsBefore,
      ...DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.postflightObjects,
      ...DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.partialObjects,
      ...TRAINING_MUTATION_LEDGER_MANIFEST.requiredObjectsBefore,
      ...TRAINING_MUTATION_LEDGER_MANIFEST.postflightObjects,
      ...TRAINING_MUTATION_LEDGER_MANIFEST.partialObjects,
      ...AUTH_MULTIUSER_MANIFEST.requiredObjectsBefore,
      ...AUTH_MULTIUSER_MANIFEST.postflightObjects,
      ...AUTH_MULTIUSER_MANIFEST.partialObjects,
      ...TRAINING_SESSION_CONTEXT_MANIFEST.requiredObjectsBefore,
      ...TRAINING_SESSION_CONTEXT_MANIFEST.postflightObjects,
      ...TRAINING_SESSION_CONTEXT_MANIFEST.partialObjects,
    ])].sort());
  });

  it("accepts only the exact full Active Energy pending set with Stage 02 preserved", () => {
    const migrations = ["20260801000000_baseline", ...STAGE_02_MANIFEST.migrations.map(({ name }) => name), ...EXPECTED_PENDING_MIGRATIONS];
    const result = evaluateProductionPreflight(preflightFixture(migrations), migrations);
    expect(result.readyForOwnerAuthorization).toBe(true);
    expect(result.pending).toEqual([...EXPECTED_PENDING_MIGRATIONS].sort());
  });

  it("blocks failed rows, partial target objects, and DDL-conflicting locks while retaining long-transaction diagnostics", () => {
    const migrations = ["20260801000000_baseline", ...STAGE_02_MANIFEST.migrations.map(({ name }) => name), ...EXPECTED_PENDING_MIGRATIONS];
    const report = preflightFixture(migrations);
    report.migrations.push({ name: "20260801000000_baseline", startedAt: "2026-09-02T00:00:00.000Z", finishedAt: null, rolledBackAt: null, hasLogs: true });
    report.objects.find((object) => object.name === ACTIVE_ENERGY_UNIFIED_MANIFEST.postflightObjects[0]).present = true;
    report.longTransactions.push({ pid: 100, xactAgeSeconds: 500 });
    report.conflictingLocks.push({ pid: 100, relation: "PhysiologyV7Lifecycle", mode: "AccessShareLock", granted: true });

    const result = evaluateProductionPreflight(report, migrations);
    expect(result.readyForOwnerAuthorization).toBe(false);
    expect(result.blockers.join(" ")).toContain("Incomplete/failed migration");
    expect(result.blockers.join(" ")).toContain("already exist");
    expect(result.blockers.join(" ")).toContain("conflict with the exact migration DDL");
    expect(result.diagnostics.longTransactions).toEqual(report.longTransactions);
  });

  it("allows unrelated prepared transactions only with complete lock diagnostics", async () => {
    const sql = await readFile(new URL("../scripts/production-db-preflight.sql", import.meta.url), "utf8");
    expect(sql).toContain("LEFT JOIN pg_stat_activity a ON a.pid = l.pid");
    expect(sql).toContain("prepared_transactions AS (");
    expect(sql).toContain("'preparedTransactions'");
    expect(sql).toContain('prepared AS "preparedAt"');
    expect(sql).toContain('transaction::text AS transaction');
    expect(sql).toContain("l.pid IS NULL OR l.pid <> pg_backend_pid()");
    expect(sql).toContain("CASE WHEN l.pid IS NULL THEN 'prepared-transaction'");

    const migrations = ["20260801000000_baseline", ...STAGE_02_MANIFEST.migrations.map(({ name }) => name), ...EXPECTED_PENDING_MIGRATIONS];
    const evaluatePreparedTransactions = (transactions, ...lockInventory) => {
      const fixture = { ...preflightFixture(migrations), preparedTransactions: transactions };
      if (lockInventory.length) fixture.conflictingLocks = lockInventory[0];
      return evaluateProductionPreflight(fixture, migrations);
    };
    const preparedTransactions = [{ gid: "diagnostic-only", transaction: "42", preparedAt: "2026-09-01T00:00:00Z", database: "bodycast" }];
    const report = evaluatePreparedTransactions(preparedTransactions);
    expect(report.readyForOwnerAuthorization).toBe(true);
    expect(report.preparedTransactions).toEqual(preparedTransactions);

    const transaction = (gid, xid) => ({ gid, transaction: xid, preparedAt: "2026-09-01T00:00:00Z", database: "bodycast" });
    expect(evaluatePreparedTransactions([transaction("g".repeat(199), "1")]).readyForOwnerAuthorization).toBe(true);
    for (const gid of ["g".repeat(200), "g".repeat(201), "é".repeat(100)]) {
      expect(evaluatePreparedTransactions([transaction(gid, "2")]).readyForOwnerAuthorization).toBe(false);
    }
    expect(Buffer.byteLength("é".repeat(100), "utf8")).toBe(200);

    for (const xid of ["1", "4294967295"]) {
      expect(evaluatePreparedTransactions([transaction("valid-xid", xid)]).readyForOwnerAuthorization).toBe(true);
    }
    for (const xid of ["0", "4294967296", "01", "+1", "1.0", "9".repeat(40)]) {
      expect(evaluatePreparedTransactions([transaction("invalid-xid", xid)]).readyForOwnerAuthorization).toBe(false);
    }
    expect(evaluatePreparedTransactions([transaction("duplicate-gid", "3"), transaction("duplicate-gid", "4")]).readyForOwnerAuthorization).toBe(false);
    expect(evaluatePreparedTransactions([transaction("first-gid", "5"), transaction("second-gid", "5")]).readyForOwnerAuthorization).toBe(false);
    expect(evaluatePreparedTransactions([transaction(" ", "6")]).readyForOwnerAuthorization).toBe(false);

    const conflictingPreparedLock = {
      pid: null, blockerType: "prepared-transaction", relation: "DailyModelState", mode: "RowExclusiveLock",
      granted: true, requiredLockMode: "AccessExclusiveLock",
    };
    const blocked = evaluatePreparedTransactions(preparedTransactions, [conflictingPreparedLock]);
    expect(blocked.readyForOwnerAuthorization).toBe(false);
    expect(blocked.blockers.join(" ")).toContain("conflict with the exact migration DDL");

    for (const conflictingLocks of [undefined, null, "unknown"]) {
      const unknownInventory = evaluatePreparedTransactions(preparedTransactions, conflictingLocks);
      expect(unknownInventory.readyForOwnerAuthorization).toBe(false);
      expect(unknownInventory.blockers.join(" ")).toContain("lock inventory is unknown or malformed");
    }

    for (const preparedAt of ["invalid", "0", "2026-02-30T00:00:00Z"]) {
      const malformedPrepared = evaluatePreparedTransactions([{ ...transaction("incomplete", "42"), preparedAt }]);
      expect(malformedPrepared.readyForOwnerAuthorization).toBe(false);
      expect(malformedPrepared.blockers.join(" ")).toContain("Prepared transaction state is unknown");
    }
  });

  it("requires restored migration history and baseline tables to match the source report", () => {
    const source = preflightFixture(["20260801000000_baseline", ...STAGE_02_MANIFEST.migrations.map(({ name }) => name), ...EXPECTED_PENDING_MIGRATIONS]);
    expect(verifyRestoredBackup(
      source,
      { migrationHistory: source.migrations, objects: source.objects, logicalDataFingerprint: source.logicalDataFingerprint,
        readability: Object.fromEntries(["Workout", "Profile", "ModelEpisode", "PhysiologyV7Lifecycle", "DailyModelState", "StrengthDiarySession", "ExerciseCatalog"].map((name) => [name, { rowCount: 1 }])) },
    ).verified).toBe(true);
    expect(verifyRestoredBackup(
      source,
      { migrationHistory: [], objects: source.objects, logicalDataFingerprint: "0".repeat(64), readability: { Workout: { rowCount: 0 } } },
    ).verified).toBe(false);
  });
});

describe("disposable restore safety gate", () => {
  it("accepts only explicitly labelled nonproduction disposable containers on local Docker", () => {
    expect(isDisposableNonProductionTarget({ container: "bodycast-test-pg", environment: "nonproduction", disposable: "true" })).toBe(true);
    expect(isDisposableNonProductionTarget({ container: "bodycast-db-prod", environment: "nonproduction", disposable: "true" })).toBe(false);
    expect(isDisposableNonProductionTarget({ container: "bodycast-test-pg", environment: "production", disposable: "true" })).toBe(false);
    expect(isDisposableNonProductionTarget({ container: "bodycast-test-pg", environment: "nonproduction", disposable: "false" })).toBe(false);
    expect(isProductionLikeName("prod")).toBe(true);
    expect(isProductionLikeName("production-context")).toBe(true);
    expect(isProductionLikeName("bodycast-test-pg")).toBe(false);
    expect(isLocalDockerEndpoint("npipe:////./pipe/docker_engine")).toBe(true);
    expect(isLocalDockerEndpoint("npipe:////./pipe/dockerDesktopLinuxEngine")).toBe(true);
    expect(isLocalDockerEndpoint("npipe:////prod-host/pipe/docker_engine")).toBe(false);
    expect(isLocalDockerEndpoint("npipe:////./pipe/docker_engine/extra")).toBe(false);
    expect(isLocalDockerEndpoint("npipe:///./pipe/docker_engine")).toBe(false);
    expect(isLocalDockerEndpoint("unix:///var/run/docker.sock")).toBe(true);
    expect(isLocalDockerEndpoint("ssh://production.example/docker.sock")).toBe(false);
    expect(isLocalDockerEndpoint("tcp://10.0.0.3:2376")).toBe(false);
  });

  it("refuses a restore without explicit nonproduction confirmation before contacting Docker", async () => {
    await expect(verifyEncryptedBackupOnDisposableTarget({
      container: "bodycast-db-prod",
      user: "bodycast",
      backup: "bodycast.pgdump.enc",
      confirmation: "",
    }, {})).rejects.toThrow("Explicit container/user/backup");
  });

  it("rejects production-like restore container names before inspecting Docker or reading a key", async () => {
    await expect(verifyEncryptedBackupOnDisposableTarget({
      container: "bodycast-db-prod",
      user: "bodycast",
      backup: "not-present.pgdump.enc",
      confirmation: "nonproduction-disposable",
    }, {})).rejects.toThrow("production-like container names are forbidden");
  });

  it("refuses an implicit or unconfirmed backup source before contacting Docker", async () => {
    await expect(createEncryptedPostgresBackup({
      container: "bodycast-db-prod",
      database: "bodycast",
      user: "bodycast",
      output: "bodycast-production-20261001T120000Z.pgdump.enc",
      confirmation: "",
    }, {})).rejects.toThrow("Explicit container/database/user/output");

    await expect(createEncryptedPostgresBackup({
      container: "bodycast-db-prod",
      database: "bodycast",
      user: "bodycast",
      output: "bodycast-production.pgdump.enc",
      confirmation: "read-only-production-snapshot",
    }, { PRODUCTION_BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") })).rejects.toThrow("UTC timestamp");
  });

  it("rejects a remote DOCKER_CONTEXT combined with a local-looking DOCKER_HOST", () => {
    expect(() => dockerTargetSelection({
      DOCKER_CONTEXT: "remote-context",
      DOCKER_HOST: "unix:///var/run/docker.sock",
    })).toThrow("DOCKER_CONTEXT and DOCKER_HOST conflict");
  });
});

describe("workflow mutation boundary", () => {
  it("rehearses the Training manifest from the exact 79-migration production predecessor", async () => {
    const workflow = (await readFile(new URL("../.github/workflows/production-migration-safety-ci.yml", import.meta.url), "utf8"))
      .replace(/\r\n/g, "\n");
    const setupStart = workflow.indexOf("# Production advances from the 77-migration Auth release");
    const trainingPreflight = workflow.indexOf('SESSION_CONTEXT_CANONICAL_FINGERPRINT_BEFORE=');
    expect(setupStart).toBeGreaterThanOrEqual(0);
    expect(trainingPreflight).toBeGreaterThan(setupStart);
    const setup = workflow.slice(setupStart, trainingPreflight);
    expect(setup).toContain("20261121130000_training_plan_intent");
    expect(setup).toContain("20261122140000_session_load_assessment");
    expect(setup).toContain('test "$training_baseline_count" = 79');
    expect(setup).toContain('test "$training_applied_count" = 79');
    expect(setup).toContain('npx prisma migrate deploy --schema "$training_baseline_root/prisma/schema.prisma"');
  });

  it("keeps only the safety-only unit and syntax checks while retaining the shell regression", async () => {
    const safetyWorkflow = (await readFile(new URL("../.github/workflows/production-migration-safety-ci.yml", import.meta.url), "utf8"))
      .replace(/\r\n/g, "\n");
    const safetyRegressionJob = safetyWorkflow.split("\n  safety-unit-regressions:\n")[1]
      ?.split("\n  migrator-image-and-compose:\n")[0] ?? "";
    const unitRuns = safetyRegressionJob.match(/^[ \t]*run: npm run test:unit --.*$/gm) ?? [];
    expect(unitRuns.map((line) => line.trim())).toEqual([
      "run: npm run test:unit -- tests/postgres-storage-peak-sampler.container.test.mjs",
    ]);
    expect(safetyRegressionJob).toContain('BODYCAST_REQUIRE_POSTGRES_STORAGE_CONTAINER_TEST: "1"');

    const migrationChecksumJob = safetyWorkflow.split("\n  postgres-migration-checksum:\n")[1]
      ?.split("\n  postgres-backup-restore-smoke:\n")[0] ?? "";
    expect(migrationChecksumJob).not.toBe("");
    expect(migrationChecksumJob).not.toContain("bash -n");
    expect(migrationChecksumJob).toContain("bash tests/production-migration-release-tooling.sh");
  });

  it("keeps production inspection read-only and runs migrate deploy only on the restored disposable database", async () => {
    const workflow = await readFile(new URL("../.github/workflows/production-migration-preflight.yml", import.meta.url), "utf8");
    const safetyWorkflow = await readFile(new URL("../.github/workflows/production-migration-safety-ci.yml", import.meta.url), "utf8");
    const sql = await readFile(new URL("../scripts/production-db-preflight.sql", import.meta.url), "utf8");
    expect(safetyWorkflow).toMatch(/^on:\r?\n  push:\r?\n    branches:\r?\n      - main/m);
    expect(safetyWorkflow).toContain("production-migration-safety-${{ github.event.pull_request.number || github.sha }}");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("pg_dump --format=custom");
    expect(workflow).toContain("production-backup-envelope.mjs encrypt");
    expect(workflow).toContain("isolated-postgres:");
    expect(workflow).toContain("docker.io/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24");
    expect(workflow).not.toMatch(/(?:POSTGRES_IMAGE:\s+|--entrypoint pg_restore\s+)postgres@sha256:/);
    expect(workflow).not.toMatch(/image:\s+postgres:17-alpine\s*$/m);
    expect(workflow).toContain("scripts/filter-ssh-known-hosts.mjs");
    expect(workflow).toContain('df -B1 --output=avail "$DB_DATA_PATH"');
    expect(workflow).not.toContain("df -PB1 --output=avail");
    expect(safetyWorkflow).toContain('"scripts/filter-ssh-known-hosts.mjs"');
    expect(workflow).toContain("DATABASE_URL: postgresql://bodycast_restore:");
    expect(workflow).toMatch(/DATABASE_URL:\s+postgresql:\/\/[^@\s]+@127\.0\.0\.1:5432\/bodycast_restore\s*$/m);
    expect(workflow).toContain("npx prisma migrate deploy --schema prisma/schema.prisma");
    expect(workflow.indexOf("node scripts/production-migration-restore-check.mjs --base")).toBeLessThan(workflow.indexOf("npx prisma migrate deploy --schema prisma/schema.prisma"));
    expect(workflow).toContain("production migration: NOT EXECUTED");
    expect(sql).toMatch(/^BEGIN READ ONLY;/);
    expect(sql).toContain("JOIN ddl_targets t ON t.table_name = c.relname");
    expect(sql).toContain("l.pid IS NULL OR l.pid <> pg_backend_pid()");
    expect(sql).not.toMatch(/^\s*(ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/im);
    expect(safetyWorkflow).toContain("name: Exact legacy 65-schema V4 recovery tool image");
    expect(safetyWorkflow).toContain('LEGACY_SHA="$(node --input-type=module -e \'import { LEGACY_V4_RECOVERY } from "./scripts/production-v4-derived-recovery.mjs"; process.stdout.write(LEGACY_V4_RECOVERY.sourceSha)\')"');
    expect(safetyWorkflow).not.toContain("LEGACY_SHA: 35c556772759ea03c2728de921c1825f454d59c2");
    expect(safetyWorkflow).toContain("BASELINE_SHA: 0f93f37dd6a4208cfc74331a0fb4c063c542c6bd");
    expect(safetyWorkflow).not.toMatch(/image:\s+postgres@sha256:/);
    expect(safetyWorkflow).not.toMatch(/image:\s+postgres:17-alpine\s*$/m);
    const smoke = await readFile(new URL("../scripts/ci/production-safety-postgres-smoke.mjs", import.meta.url), "utf8");
    const cutbackWorkflow = await readFile(new URL("../.github/workflows/production-database-cutback.yml", import.meta.url), "utf8");
    const cutbackScript = await readFile(new URL("../scripts/production-database-cutback.sh", import.meta.url), "utf8");
    const cutbackSmoke = await readFile(new URL("../scripts/ci/production-database-cutback-postgres-smoke.mjs", import.meta.url), "utf8");
    const restoreScript = await readFile(new URL("../scripts/restore-encrypted-postgres-backup.mjs", import.meta.url), "utf8");
    expect(workflow).toContain("node scripts/restore-encrypted-postgres-backup.mjs");
    expect(workflow).not.toContain("bodycast-archive-list.txt");
    expect(smoke).toContain("restoreEncryptedPostgresBackup");
    expect(smoke).toContain('const POSTGRES_IMAGE = "docker.io/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24"');
    expect(smoke).not.toContain('"postgres:17-alpine"');
    expect(cutbackWorkflow).toContain("docker run --rm -i docker.io/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24");
    expect(cutbackScript).toContain('readonly POSTGRES_IMAGE="docker.io/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24"');
    expect(cutbackSmoke).toContain('const IMAGE = "docker.io/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24"');
    expect(restoreScript).toContain("export function assertPinnedPostgresImage(image)");
    expect(restoreScript).toContain("const image = assertPinnedPostgresImage(env.POSTGRES_IMAGE)");
  });
});

describe("pinned PostgreSQL registry consistency", () => {
  it("uses the same Docker Hub digest across CI, production workflows, and PostgreSQL helpers", async () => {
    const image = "docker.io/library/postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24";
    const files = [
      "../.github/workflows/ci.yml",
      "../.github/workflows/production-migration-preflight.yml",
      "../.github/workflows/production-full-history-recalculate.yml",
      "../.github/workflows/production-migration-safety-ci.yml",
      "../.github/workflows/production-database-cutback.yml",
      "../scripts/production-database-cutback.sh",
      "../scripts/ci/production-database-cutback-postgres-smoke.mjs",
      "../scripts/ci/production-safety-postgres-smoke.mjs",
    ];

    for (const file of files) {
      const contents = await readFile(new URL(file, import.meta.url), "utf8");
      const references = contents.match(/(?:public\.ecr\.aws\/docker\/library\/postgres|docker\.io\/library\/postgres)[^\s"']*/g) ?? [];
      expect(references.length, file).toBeGreaterThan(0);
      expect(references.every((reference) => reference === image), file).toBe(true);
    }
  });
});
