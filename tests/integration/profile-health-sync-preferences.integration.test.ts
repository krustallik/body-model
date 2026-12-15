import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  HEALTH_SYNC_PREFERENCE_KEYS,
  type HealthSyncPreferences,
} from "@/modules/profile/profile.preferences";

const EXPECTED_DATABASE = "bodycast_healthsync_preferences_test";
const EXPECTED_ROLE = "bodycast_healthsync_preferences_test";
const EXPECTED_PORT = "55451";
const EXISTING_PROFILE_ID = 1;
const SECOND_PROFILE_ID = 992_113;
const PREFERENCES_MIGRATION = "20261202130000_health_sync_preferences";
const LATEST_MIGRATION = "20261203140000_body_composition_reference_measurement";

function requireDisposableLoopbackDatabase(): void {
  if (process.env.BODYCAST_HEALTHSYNC_PREFERENCES_TEST !== "1") {
    throw new Error("HealthSync preference integration tests require BODYCAST_HEALTHSYNC_PREFERENCES_TEST=1.");
  }
  let url: URL;
  try {
    url = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("HealthSync preference integration tests require an explicit disposable DATABASE_URL.");
  }
  if (url.protocol !== "postgresql:"
    || url.hostname !== "127.0.0.1"
    || url.port !== EXPECTED_PORT
    || decodeURIComponent(url.username) !== EXPECTED_ROLE
    || decodeURIComponent(url.pathname.slice(1)) !== EXPECTED_DATABASE
    || url.search
    || url.hash) {
    throw new Error("HealthSync preference integration tests accept only the exact disposable loopback test database.");
  }
}

requireDisposableLoopbackDatabase();

const { PrismaClient } = await import("@prisma/client");
const { ProfileRepository } = await import("@/modules/profile/profile.repository");
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const repository = new ProfileRepository(prisma);
let previousExistingPreferences: HealthSyncPreferences | null = null;
let secondProfileCreated = false;

describe("HealthSync Profile preferences PostgreSQL persistence", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string; version: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser", version() AS "version"
    `;
    if (identity[0]?.databaseName !== EXPECTED_DATABASE || identity[0]?.databaseUser !== EXPECTED_ROLE
      || !identity[0]?.version.startsWith("PostgreSQL 17.")) {
      throw new Error("HealthSync preference integration test connected outside its exact PostgreSQL 17 disposable database identity.");
    }
    const migrations = await prisma.$queryRaw<Array<{ migration_name: string; finished_at: Date | null }>>`
      SELECT migration_name, finished_at
      FROM "_prisma_migrations"
      WHERE migration_name IN (${PREFERENCES_MIGRATION}, ${LATEST_MIGRATION})
        AND rolled_back_at IS NULL
    `;
    const preferencesMigration = migrations.find((migration) => migration.migration_name === PREFERENCES_MIGRATION);
    const latestMigration = migrations.find((migration) => migration.migration_name === LATEST_MIGRATION);
    if (!preferencesMigration?.finished_at
      || !latestMigration?.finished_at) {
      throw new Error("HealthSync preference integration database must have all current migrations applied.");
    }

    const existing = await prisma.profile.findUnique({
      where: { id: EXISTING_PROFILE_ID },
      select: { id: true, createdAt: true, healthSyncPreferences: true },
    });
    if (!existing || existing.createdAt >= preferencesMigration.finished_at) {
      throw new Error("Profile 1 must be a synthetic existing profile created before the HealthSync preferences migration.");
    }
    if (await prisma.profile.findUnique({ where: { id: SECOND_PROFILE_ID }, select: { id: true } })) {
      throw new Error("HealthSync preference fixture profile already exists; refusing to reuse it.");
    }
    previousExistingPreferences = existing.healthSyncPreferences as HealthSyncPreferences;
    await prisma.profile.create({ data: { id: SECOND_PROFILE_ID }, select: { id: true } });
    secondProfileCreated = true;
  }, 30_000);

  afterAll(async () => {
    try {
      if (secondProfileCreated) await prisma.profile.delete({ where: { id: SECOND_PROFILE_ID } });
      if (previousExistingPreferences !== null) {
        await repository.patchHealthSyncPreferences(EXISTING_PROFILE_ID, previousExistingPreferences);
      }
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);

  it("backfills existing profiles, round-trips every switch, merges partial updates, and isolates profiles", async () => {
    expect(HEALTH_SYNC_PREFERENCE_KEYS).toHaveLength(Object.keys(HEALTH_SYNC_PREFERENCE_DEFAULTS).length);
    expect(await repository.get(EXISTING_PROFILE_ID)).toMatchObject({
      healthSyncPreferences: HEALTH_SYNC_PREFERENCE_DEFAULTS,
    });
    expect(await repository.get(SECOND_PROFILE_ID)).toMatchObject({
      healthSyncPreferences: HEALTH_SYNC_PREFERENCE_DEFAULTS,
    });

    // Every switch off (sleep phases follow sleep duration, so the set is consistent).
    const allPreferences = Object.fromEntries(
      HEALTH_SYNC_PREFERENCE_KEYS.map((key) => [key, false]),
    ) as HealthSyncPreferences;
    expect(await repository.patchHealthSyncPreferences(EXISTING_PROFILE_ID, allPreferences)).toMatchObject({
      healthSyncPreferences: allPreferences,
    });

    // Sync-sourced switches read as off while phone sync is off, so the update turns sync on first.
    // Resting heart rate needs heart rate: the stored state keeps both on together, as the route enforces.
    const partialUpdate = { ...allPreferences, healthSyncEnabled: true, heartRate: true, restingHeartRate: true, sleepDuration: true };
    expect(await repository.patchHealthSyncPreferences(EXISTING_PROFILE_ID, { healthSyncEnabled: true, heartRate: true, restingHeartRate: true, sleepDuration: true }))
      .toMatchObject({ healthSyncPreferences: partialUpdate });
    expect(await repository.get(SECOND_PROFILE_ID)).toMatchObject({
      healthSyncPreferences: HEALTH_SYNC_PREFERENCE_DEFAULTS,
    });
  }, 30_000);
});
