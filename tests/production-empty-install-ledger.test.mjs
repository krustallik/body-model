import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readMigrationTree, successfulMigrationHistory, verifyFreshMigrationLedger, verifyMigrationLedger } from "../scripts/production-empty-install-ledger.mjs";

const migration = { name: "20260101000000_first", checksum: "a".repeat(64) };
const applied = [{ name: migration.name, checksum: migration.checksum, finishedAt: new Date(), rolledBackAt: null }];
const emptyCounts = { DailyHealthData: 0, Workout: 0, StrengthDiarySession: 0 };

describe("fresh empty-install migration verification", () => {
  it("verifies an exact already-populated migration ledger without inspecting or assuming user data is empty", () => {
    expect(verifyMigrationLedger({ migrations: [migration], rows: applied }))
      .toMatchObject({ migrationCount: 1, migrationTreeDigest: expect.any(String) });
  });

  it("accepts one exact successful attempt after valid Prisma rolled-back attempts", () => {
    const recovered = [
      { ...applied[0], startedAt: new Date("2026-01-01T00:00:00Z"), finishedAt: null,
        rolledBackAt: new Date("2026-01-01T00:00:01Z"), hasLogs: true },
      { ...applied[0], startedAt: new Date("2026-01-01T00:00:02Z"), finishedAt: new Date("2026-01-01T00:00:03Z"),
        rolledBackAt: null, hasLogs: false },
    ];
    expect(successfulMigrationHistory(recovered, migration.checksum)).toBe(recovered[1]);
    expect(verifyMigrationLedger({ migrations: [migration], rows: recovered }))
      .toMatchObject({ migrationCount: 1, migrationTreeDigest: expect.any(String) });
  });

  it.each([
    ["checksum drift in a rolled-back attempt", [{ ...applied[0], startedAt: new Date("2026-01-01T00:00:00Z"), finishedAt: null, rolledBackAt: new Date("2026-01-01T00:00:01Z"), hasLogs: true, checksum: "b".repeat(64) }, { ...applied[0], startedAt: new Date(), hasLogs: false }]],
    ["unresolved failed attempt", [{ ...applied[0], startedAt: new Date("2026-01-01T00:00:00Z"), finishedAt: null, rolledBackAt: null, hasLogs: true }, applied[0]]],
    ["missing failure evidence", [{ ...applied[0], startedAt: new Date("2026-01-01T00:00:00Z"), finishedAt: null, rolledBackAt: new Date("2026-01-01T00:00:01Z"), hasLogs: false }, applied[0]]],
    ["duplicate successful attempts", [applied[0], applied[0]]],
  ])("rejects unsafe recovered history: %s", (_label, rows) => {
    expect(successfulMigrationHistory(rows, migration.checksum)).toBeNull();
    expect(() => verifyMigrationLedger({ migrations: [migration], rows })).toThrow(/invalid recovery history/);
  });

  it.each([
    ["missing row", []],
    ["extra row", [...applied, { ...applied[0], name: "20260102000000_extra" }]],
    ["changed checksum", [{ ...applied[0], checksum: "b".repeat(64) }]],
    ["incomplete row", [{ ...applied[0], finishedAt: null }]],
    ["rolled back row", [{ ...applied[0], rolledBackAt: new Date() }]],
  ])("fails closed for schema-only %s", (_label, rows) => {
    expect(() => verifyMigrationLedger({ migrations: [migration], rows })).toThrow();
  });

  it("accepts every exact successful migration on an empty profile/source database", () => {
    expect(verifyFreshMigrationLedger({ migrations: [migration], rows: applied, profileCount: 0, sourceCounts: emptyCounts }))
      .toMatchObject({ migrationCount: 1, profileCount: 0, sourceCounts: emptyCounts });
  });

  it.each([
    ["missing migration", [], /missing or duplicated/],
    ["duplicate migration", [...applied, ...applied], /duplicated/],
    ["unreviewed migration", [...applied, { ...applied[0], name: "20260102000000_extra" }], /absent from the exact release tree/],
    ["changed checksum", [{ ...applied[0], checksum: "b".repeat(64) }], /checksum differs/],
    ["incomplete migration", [{ ...applied[0], finishedAt: null }], /incomplete or rolled back/],
    ["rolled-back migration", [{ ...applied[0], rolledBackAt: new Date() }], /incomplete or rolled back/],
  ])("fails closed for %s", (_name, rows, expected) => {
    expect(() => verifyFreshMigrationLedger({ migrations: [migration], rows, profileCount: 0, sourceCounts: emptyCounts }))
      .toThrow(expected);
  });

  it("rejects a non-empty user profile or raw source table", () => {
    expect(() => verifyFreshMigrationLedger({ migrations: [migration], rows: applied, profileCount: 1, sourceCounts: emptyCounts }))
      .toThrow(/user profile/);
    expect(() => verifyFreshMigrationLedger({ migrations: [migration], rows: applied, profileCount: 0, sourceCounts: { ...emptyCounts, Workout: 1 } }))
      .toThrow(/pre-existing Workout rows/);
  });

  it("allows only the single pre-existing legacy profile in test migration rehearsals", () => {
    expect(verifyFreshMigrationLedger({
      migrations: [migration], rows: applied, profileCount: 1, profileIds: [1], sourceCounts: emptyCounts, allowLegacyProfileOne: true,
    })).toMatchObject({ profileCount: 1, sourceCounts: emptyCounts });
    expect(() => verifyFreshMigrationLedger({
      migrations: [migration], rows: applied, profileCount: 2, profileIds: [1, 2], sourceCounts: emptyCounts, allowLegacyProfileOne: true,
    })).toThrow(/unexpected user profile/);
    expect(() => verifyFreshMigrationLedger({
      migrations: [migration], rows: applied, profileCount: 1, profileIds: [2], sourceCounts: emptyCounts, allowLegacyProfileOne: true,
    })).toThrow(/unexpected user profile/);
  });

  it("hashes every SQL file in the dynamically discovered migration tree", async () => {
    const tree = await readMigrationTree(resolve("prisma/migrations"));
    const expected = createHash("sha256");
    for (const item of tree.migrations) {
      const sql = await readFile(resolve("prisma/migrations", item.name, "migration.sql"));
      expect(createHash("sha256").update(sql).digest("hex")).toBe(item.checksum);
      expected.update(`${item.name}\t${item.checksum}\n`);
    }
    expect(tree.digest).toBe(expected.digest("hex"));
  });
});
