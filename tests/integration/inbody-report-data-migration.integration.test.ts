import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";

const EXPECTED_DATABASE = "bodycast_inbody_migration_test";
const EXPECTED_ROLE = "bodycast_inbody_test";
const EXPECTED_PORT = "55444";
const databaseUrl = process.env.DATABASE_URL;

function requireDisposableLoopbackDatabase(value: string | undefined): string {
  let url: URL;
  try {
    url = new URL(value ?? "");
  } catch {
    throw new Error("InBody migration integration test requires an explicit disposable DATABASE_URL.");
  }
  if (url.protocol !== "postgresql:"
    || url.hostname !== "127.0.0.1"
    || url.port !== EXPECTED_PORT
    || decodeURIComponent(url.username) !== EXPECTED_ROLE
    || decodeURIComponent(url.pathname.slice(1)) !== EXPECTED_DATABASE
    || url.search
    || url.hash) {
    throw new Error("InBody migration integration test accepts only its exact disposable loopback PostgreSQL database.");
  }
  return value!;
}

const safeDatabaseUrl = requireDisposableLoopbackDatabase(databaseUrl);
const prisma = new PrismaClient({ datasourceUrl: safeDatabaseUrl });
const blocker = new PrismaClient({ datasourceUrl: safeDatabaseUrl });
const tableName = '"BodyCompositionReferenceMeasurement"';
const migrationPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../prisma/migrations/20261206120000_store_inbody_report_data/migration.sql",
);
const migrationSql = await readFile(migrationPath, "utf8");
const migrationStatements = migrationSql.split(";").map((statement) => statement.trim()).filter(Boolean);
const legacyId = 721_001;
const oldAppInsertId = 721_002;

type HistoryRow = {
  id: number;
  schemaVersion: number;
  measuredOn: string;
  deviceModel: string;
  deviceModelKey: string;
  weightKg: string;
  bodyFatPercent: string;
  reportData: unknown;
};

async function readLegacyValues(): Promise<Array<Record<string, unknown>>> {
  return prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT "id", "profileId", "measuredOn"::text, "enteredAt", "source",
      "deviceModel", "deviceModelKey", "protocolNotes", "weightKg"::text, "bodyFatPercent"::text,
      "weightUncertaintyKg"::text, "bodyFatUncertaintyPercentagePoints"::text, "uncertaintyBasis", "schemaVersion"
    FROM ${tableName} WHERE "id" = ${legacyId}`);
}

async function applyMigrationInTransaction(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const statement of migrationStatements) await tx.$executeRawUnsafe(statement);
  }, { timeout: 10_000 });
}

describe("InBody reportData expansion migration on disposable PostgreSQL", () => {
  beforeAll(async () => {
    await Promise.all([prisma.$connect(), blocker.$connect()]);
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity[0]?.databaseName !== EXPECTED_DATABASE || identity[0]?.databaseUser !== EXPECTED_ROLE) {
      throw new Error("InBody migration test connected outside its exact disposable database identity.");
    }
    const existing = await prisma.$queryRawUnsafe<Array<{ tableName: string | null }>>(
      `SELECT to_regclass('public."BodyCompositionReferenceMeasurement"')::text AS "tableName"`,
    );
    if (existing[0]?.tableName) throw new Error("InBody migration test table already exists; refusing to reuse it.");

    await prisma.$executeRawUnsafe(`CREATE TABLE ${tableName} (
      "id" INTEGER PRIMARY KEY,
      "profileId" INTEGER NOT NULL,
      "measuredOn" DATE NOT NULL,
      "enteredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT TIMESTAMPTZ '2026-01-02 03:04:05.000+00',
      "source" VARCHAR(16) NOT NULL DEFAULT 'INBODY',
      "deviceModel" VARCHAR(80) NOT NULL,
      "deviceModelKey" VARCHAR(80) NOT NULL,
      "protocolNotes" VARCHAR(500),
      "weightKg" DECIMAL(7,3) NOT NULL,
      "bodyFatPercent" DECIMAL(6,3) NOT NULL,
      "weightUncertaintyKg" DECIMAL(7,3) NOT NULL,
      "bodyFatUncertaintyPercentagePoints" DECIMAL(6,3) NOT NULL,
      "uncertaintyBasis" VARCHAR(32) NOT NULL,
      "schemaVersion" INTEGER NOT NULL DEFAULT 1,
      CONSTRAINT "BodyCompositionReferenceMeasurement_schema_version_check" CHECK ("schemaVersion" = 1)
    )`);
    await prisma.$executeRawUnsafe(`INSERT INTO ${tableName} (
      "id", "profileId", "measuredOn", "deviceModel", "deviceModelKey", "protocolNotes", "weightKg",
      "bodyFatPercent", "weightUncertaintyKg", "bodyFatUncertaintyPercentagePoints", "uncertaintyBasis"
    ) VALUES (${legacyId}, 812, DATE '2026-01-01', 'InBody 580', 'inbody 580', 'synthetic legacy row',
      80.125, 20.500, 0.250, 1.500, 'operator-estimate')`);
  }, 30_000);

  afterAll(async () => {
    try {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${tableName}`);
    } finally {
      await Promise.all([prisma.$disconnect(), blocker.$disconnect()]);
    }
  }, 30_000);

  it("preserves legacy rows and old inserts, enforces v2 data, and rolls back a lock-timed-out DDL transaction", async () => {
    const originalLegacyValues = await readLegacyValues();
    expect(originalLegacyValues).toHaveLength(1);

    let releaseBlocker!: () => void;
    let signalLockAcquired!: () => void;
    const lockAcquired = new Promise<void>((resolve) => { signalLockAcquired = resolve; });
    const releaseLock = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    const blockerTransaction = blocker.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT "id" FROM ${tableName} WHERE "id" = ${legacyId}`);
      signalLockAcquired();
      await releaseLock;
    }, { timeout: 10_000 });
    try {
      await lockAcquired;
      await expect(prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '150ms'");
        for (const statement of migrationStatements) await tx.$executeRawUnsafe(statement);
      }, { timeout: 5_000 })).rejects.toThrow();
    } finally {
      releaseBlocker();
      await blockerTransaction;
    }

    const columnsAfterTimeout = await prisma.$queryRaw<Array<{ columnName: string }>>`
      SELECT column_name AS "columnName" FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BodyCompositionReferenceMeasurement'
    `;
    expect(columnsAfterTimeout.map(({ columnName }) => columnName)).not.toContain("reportData");
    const constraintAfterTimeout = await prisma.$queryRaw<Array<{ constraintDefinition: string }>>`
      SELECT pg_get_constraintdef(oid) AS "constraintDefinition"
      FROM pg_constraint WHERE conname = 'BodyCompositionReferenceMeasurement_schema_version_check'
    `;
    expect(constraintAfterTimeout).toMatchObject([{ constraintDefinition: "CHECK ((\"schemaVersion\" = 1))" }]);
    expect(await readLegacyValues()).toEqual(originalLegacyValues);

    await applyMigrationInTransaction();
    const legacyAfterMigration = await prisma.$queryRaw<HistoryRow[]>`
      SELECT "id", "schemaVersion", "measuredOn"::text AS "measuredOn", "deviceModel", "deviceModelKey",
        "weightKg"::text AS "weightKg", "bodyFatPercent"::text AS "bodyFatPercent", "reportData"
      FROM ${Prisma.raw(tableName)} WHERE "id" = ${legacyId}
    `;
    expect(legacyAfterMigration).toMatchObject([{
      id: legacyId,
      schemaVersion: 1,
      measuredOn: "2026-01-01",
      deviceModel: "InBody 580",
      deviceModelKey: "inbody 580",
      weightKg: "80.125",
      bodyFatPercent: "20.500",
      reportData: null,
    }]);
    expect(await readLegacyValues()).toEqual(originalLegacyValues);

    // This insert omits schemaVersion and reportData, matching the old application write shape.
    await prisma.$executeRawUnsafe(`INSERT INTO ${tableName} (
      "id", "profileId", "measuredOn", "deviceModel", "deviceModelKey", "weightKg", "bodyFatPercent",
      "weightUncertaintyKg", "bodyFatUncertaintyPercentagePoints", "uncertaintyBasis"
    ) VALUES (${oldAppInsertId}, 812, DATE '2026-01-02', 'InBody 270', 'inbody 270',
      81.000, 21.000, 0.300, 1.600, 'operator-estimate')`);
    const legacyInsert = await prisma.$queryRaw<HistoryRow[]>`
      SELECT "id", "schemaVersion", "measuredOn"::text AS "measuredOn", "deviceModel", "deviceModelKey",
        "weightKg"::text AS "weightKg", "bodyFatPercent"::text AS "bodyFatPercent", "reportData"
      FROM ${Prisma.raw(tableName)} WHERE "id" = ${oldAppInsertId}
    `;
    expect(legacyInsert).toMatchObject([{ id: oldAppInsertId, schemaVersion: 1, reportData: null }]);

    await expect(prisma.$executeRawUnsafe(`INSERT INTO ${tableName} (
      "id", "profileId", "measuredOn", "deviceModel", "deviceModelKey", "weightKg", "bodyFatPercent",
      "weightUncertaintyKg", "bodyFatUncertaintyPercentagePoints", "uncertaintyBasis", "schemaVersion", "reportData"
    ) VALUES (721003, 812, DATE '2026-01-03', 'InBody 580', 'inbody 580', 82, 22, 0.3, 1.5,
      'operator-estimate', 2, NULL)`)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`INSERT INTO ${tableName} (
      "id", "profileId", "measuredOn", "deviceModel", "deviceModelKey", "weightKg", "bodyFatPercent",
      "weightUncertaintyKg", "bodyFatUncertaintyPercentagePoints", "uncertaintyBasis", "schemaVersion", "reportData"
    ) VALUES (721004, 812, DATE '2026-01-04', 'InBody 580', 'inbody 580', 82, 22, 0.3, 1.5,
      'operator-estimate', 2, '{"fixture":"synthetic-report-data"}'::jsonb)`)).resolves.toBe(1);
  });
});
