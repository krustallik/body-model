import { describe, expect, it } from "vitest";
import { assertExactMigrationConfirmation, canonicalSha256 } from "../scripts/production-migration-authorization.mjs";

const releaseSha = "c".repeat(40);
const emptyDigest = canonicalSha256([]);

describe("glossary-import-v1 data-only authorization", () => {
  it("accepts the digest of the empty pending set for the glossary data import", () => {
    const confirmation = `MIGRATE_PRODUCTION:${releaseSha}:${emptyDigest}`;
    expect(assertExactMigrationConfirmation({
      confirmation, releaseSha, pendingMigrationNames: [], manifestId: "glossary-import-v1",
    })).toBe(emptyDigest);
  });

  it("still refuses an empty pending set for any other manifest", () => {
    const confirmation = `MIGRATE_PRODUCTION:${releaseSha}:${emptyDigest}`;
    expect(() => assertExactMigrationConfirmation({
      confirmation, releaseSha, pendingMigrationNames: [], manifestId: "active-energy-unified-v2",
    })).toThrow("nonempty pending migration set");
    expect(() => assertExactMigrationConfirmation({
      confirmation, releaseSha, pendingMigrationNames: [],
    })).toThrow("nonempty pending migration set");
  });

  it("refuses a glossary confirmation bound to a different release or digest", () => {
    expect(() => assertExactMigrationConfirmation({
      confirmation: `MIGRATE_PRODUCTION:${"d".repeat(40)}:${emptyDigest}`, releaseSha,
      pendingMigrationNames: [], manifestId: "glossary-import-v1",
    })).toThrow("not bound to the exact release SHA");
    expect(() => assertExactMigrationConfirmation({
      confirmation: `MIGRATE_PRODUCTION:${releaseSha}:${"0".repeat(64)}`, releaseSha,
      pendingMigrationNames: [], manifestId: "glossary-import-v1",
    })).toThrow("not bound to the exact release SHA");
  });
});
