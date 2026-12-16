import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AUTH_MULTIUSER_DROPPED_OBJECTS,
  AUTH_MULTIUSER_RENAMED_OBJECTS,
  GLOSSARY_SIGNATURE_CHANGED_BY_LATER_MIGRATIONS,
  currentSchemaObjectName,
  currentSchemaObjectNames,
  postgresIdentifierName,
} from "../scripts/production-migration-manifests.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const authMigration = readFileSync(join(root, "prisma/migrations/20261027120000_auth_multiuser/migration.sql"), "utf8");

describe("production migration schema names", () => {
  it("cuts plain identifiers to PostgreSQL's 63-byte limit and leaves other inventory names alone", () => {
    expect(postgresIdentifierName("UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisodeId_date_key"))
      .toBe("UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisodeId_d");
    expect(postgresIdentifierName("ExerciseCatalog.currentLoadAccountingConfigId"))
      .toBe("ExerciseCatalog.currentLoadAccountingConfigId");
    const fn = "function:physiology_v7_model_date(integer, timestamp with time zone)";
    expect(postgresIdentifierName(fn)).toBe(fn);
  });

  it("maps a truncated pre-auth index name to the name auth_multiuser gave it", () => {
    expect(currentSchemaObjectName("UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisodeId_date_key"))
      .toBe("UnifiedExperimentalPhysiologyStateV2_profileId_modelEpisode_key");
    expect(currentSchemaObjectName("StrengthDiarySession_programId_fkey"))
      .toBe("StrengthDiarySession_profileId_programId_fkey");
  });

  it("keeps names that auth_multiuser did not touch", () => {
    expect(currentSchemaObjectName("ExerciseLoadConfiguration")).toBe("ExerciseLoadConfiguration");
    expect(currentSchemaObjectName("ExerciseLoadConfiguration_pkey")).toBe("ExerciseLoadConfiguration_pkey");
  });

  it("drops the objects auth_multiuser dropped", () => {
    const names = currentSchemaObjectNames([
      "ActiveEnergyCandidate_event_created_idx",
      "UnifiedPublicationBlock_ownerLeaseUntil_idx",
      "ExerciseLoadConfiguration_pkey",
    ]);
    expect(names).toEqual(["ExerciseLoadConfiguration_pkey"]);
  });

  it("keeps every mapping within the identifier limit", () => {
    for (const [oldName, newName] of AUTH_MULTIUSER_RENAMED_OBJECTS) {
      expect(oldName.length, oldName).toBeLessThanOrEqual(63);
      expect(newName.length, newName).toBeLessThanOrEqual(63);
    }
  });

  it("finds every new name in the auth_multiuser migration", () => {
    for (const [oldName, newName] of AUTH_MULTIUSER_RENAMED_OBJECTS) {
      expect(authMigration, `${oldName} -> ${newName}`).toContain(`"${newName}"`);
    }
  });

  it("finds every dropped object in the auth_multiuser migration", () => {
    for (const name of AUTH_MULTIUSER_DROPPED_OBJECTS) {
      expect(authMigration, name).toContain(`DROP INDEX "${name}"`);
    }
  });
});

import { existsSync } from "node:fs";

describe("glossary signature exclusions", () => {
  it("names a migration in the tree for every object whose pinned signature it changed", () => {
    for (const [name, migration] of Object.entries(GLOSSARY_SIGNATURE_CHANGED_BY_LATER_MIGRATIONS)) {
      expect(existsSync(join(root, "prisma/migrations", migration, "migration.sql")), `${name} -> ${migration}`).toBe(true);
      const base = name.replace(/^(function|trigger):/, "").split(/[(.]/)[0];
      expect(readFileSync(join(root, "prisma/migrations", migration, "migration.sql"), "utf8"), `${name} in ${migration}`).toContain(base);
    }
  });

  it("does not exclude an object the glossary import itself touches", () => {
    for (const name of Object.keys(GLOSSARY_SIGNATURE_CHANGED_BY_LATER_MIGRATIONS)) {
      expect(name.startsWith("food_word_translation"), name).toBe(false);
    }
  });
});

import { getExpectedSchemaObjectNames } from "../scripts/production-db-preflight.mjs";
import { POST_AUTH_STAGE02_NAMES_OUTSIDE_INVENTORY } from "../scripts/production-migration-preflight.mjs";

describe("glossary inventory matches the production capture", () => {
  it("reads the same object list as the default previous-app capture, so their schema digests agree", () => {
    expect(getExpectedSchemaObjectNames("glossary-import-v1")).toEqual(getExpectedSchemaObjectNames());
  });

  it("leaves out of the presence check only names that auth_multiuser renames", () => {
    expect(POST_AUTH_STAGE02_NAMES_OUTSIDE_INVENTORY.length).toBeGreaterThan(0);
    for (const name of POST_AUTH_STAGE02_NAMES_OUTSIDE_INVENTORY) {
      const renamed = [...authMigration.matchAll(/RENAME CONSTRAINT "[^"]+" TO "([^"]+)";/g)].map((match) => match[1]);
      expect(renamed, name).toContain(name);
    }
  });
});
