import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ADDITIONAL_CANONICAL_EXERCISE_IDENTITIES,
  CANONICAL_EXERCISE_IDENTITIES,
} from "@/modules/training/canonical-exercise-identity";

const stableKeyMigrationPath = "prisma/migrations/20260917200000_add_exercise_catalog_stable_key/migration.sql";
const pullUpMigrationPath = "prisma/migrations/20260920190000_add_pull_up_exercise_catalog/migration.sql";
const fiveExerciseMigrationPath = "prisma/migrations/20261017120000_add_five_training_exercises/migration.sql";
const kneeFriendlyExerciseMigrationPath = "prisma/migrations/20261205120000_add_knee_friendly_training_exercises/migration.sql";

describe("ExerciseCatalog stable-key migration contract", () => {
  const stableKeyMigration = readFileSync(stableKeyMigrationPath, "utf8").replace(/\r\n/g, "\n");
  const pullUpMigration = readFileSync(pullUpMigrationPath, "utf8").replace(/\r\n/g, "\n");
  const fiveExerciseMigration = readFileSync(fiveExerciseMigrationPath, "utf8").replace(/\r\n/g, "\n");
  const kneeFriendlyExerciseMigration = readFileSync(kneeFriendlyExerciseMigrationPath, "utf8").replace(/\r\n/g, "\n");

  it("keeps the original stable-key migration additive", () => {
    expect(stableKeyMigration).toContain('ALTER TABLE "ExerciseCatalog" ADD COLUMN "stableKey" VARCHAR(80)');
    expect(stableKeyMigration).toContain('CREATE UNIQUE INDEX "ExerciseCatalog_profileId_stableKey_key"');
    expect(stableKeyMigration).toContain('catalog."profileId" = 1');
    expect(stableKeyMigration).toContain('catalog."stableKey" IS NULL');
    expect(stableKeyMigration).toContain("RAISE EXCEPTION 'ExerciseCatalog stableKey conflict for a canonical exercise'");
  });

  it("keeps canonical identities in their owning additive migrations", () => {
    const canonicalCatalogMigrations = `${stableKeyMigration}\n${pullUpMigration}\n${fiveExerciseMigration}`;
    const additions = new Set<string>(ADDITIONAL_CANONICAL_EXERCISE_IDENTITIES.map(({ stableKey }) => stableKey));
    const kneeFriendlyKeys = new Set([
      "chair_sit_to_stand",
      "standing_hip_abduction_short_loop_band",
      "side_lying_hip_abduction_short_loop_band",
      "supported_shallow_reverse_lunge",
      "seated_knee_extension_self_resisted_loop_band",
      "supported_standing_calf_raise",
    ]);
    const previouslyMigrated = CANONICAL_EXERCISE_IDENTITIES.filter(({ stableKey }) => !additions.has(stableKey));

    expect(previouslyMigrated).toHaveLength(18);
    for (const exercise of previouslyMigrated) {
      expect(canonicalCatalogMigrations).toContain(exercise.stableKey);
      expect(canonicalCatalogMigrations).toContain(exercise.displayName);
    }

    for (const exercise of ADDITIONAL_CANONICAL_EXERCISE_IDENTITIES) {
      if (kneeFriendlyKeys.has(exercise.stableKey)) {
        expect(kneeFriendlyExerciseMigration).toContain(exercise.stableKey);
        expect(kneeFriendlyExerciseMigration).toContain(exercise.displayName);
        expect(canonicalCatalogMigrations).not.toContain(exercise.stableKey);
      } else {
        expect(canonicalCatalogMigrations).not.toContain(exercise.stableKey);
        expect(canonicalCatalogMigrations).not.toContain(exercise.displayName);
      }
    }

    expect(pullUpMigration).toContain("'pull_up'");
    expect(pullUpMigration).toContain("'Підтягування на перекладині'");
  });

  it("does not rewrite historical training sources, sessions, sets, programs, or muscle snapshots", () => {
    const canonicalCatalogMigrations = `${stableKeyMigration}\n${pullUpMigration}\n${fiveExerciseMigration}\n${kneeFriendlyExerciseMigration}`;
    expect(canonicalCatalogMigrations).not.toMatch(/(?:UPDATE|INSERT INTO|DELETE FROM|ALTER TABLE)\s+"(?:Workout|StrengthDiarySession|StrengthSessionExercise|StrengthSet|TrainingProgram|TrainingProgramVersion|ProgramExercise)"/i);
    expect(canonicalCatalogMigrations).not.toMatch(/muscleMappingSnapshot/i);
    expect(canonicalCatalogMigrations).not.toMatch(/CREATE TABLE "ExerciseCatalog"/i);
  });

  it("fails closed before assigning canonical identity to a catalog row referenced by source history", () => {
    expect(kneeFriendlyExerciseMigration).toContain('IF EXISTS (SELECT 1 FROM "Profile" WHERE "id" = 1) THEN');
    const nameLookup = kneeFriendlyExerciseMigration.indexOf('AND "name" = exercise."name"\n     FOR UPDATE;');
    const referenceGuard = kneeFriendlyExerciseMigration.indexOf('FROM "ProgramExercise" WHERE "exerciseCatalogId" = catalog_by_name_id');
    const sessionGuard = kneeFriendlyExerciseMigration.indexOf('FROM "StrengthSessionExercise" WHERE "sourceExerciseCatalogId" = catalog_by_name_id');
    const identityUpdate = kneeFriendlyExerciseMigration.indexOf('SET "stableKey" = exercise."stableKey", "isActive" = TRUE');
    expect(nameLookup).toBeGreaterThanOrEqual(0);
    expect(referenceGuard).toBeGreaterThan(nameLookup);
    expect(sessionGuard).toBeGreaterThan(referenceGuard);
    expect(identityUpdate).toBeGreaterThan(sessionGuard);
    expect(kneeFriendlyExerciseMigration).toContain("ExerciseCatalog canonical identity migration requires an unreferenced legacy row");
    expect(kneeFriendlyExerciseMigration).toMatch(/IF EXISTS\s*\([\s\S]*?\)\s*OR EXISTS\s*\([\s\S]*?\)\s*THEN\s*RAISE EXCEPTION/i);
    expect(kneeFriendlyExerciseMigration).toContain('"createdAt", "updatedAt"');
    expect(kneeFriendlyExerciseMigration).toContain('"updatedAt" = CURRENT_TIMESTAMP');
    expect(kneeFriendlyExerciseMigration).toContain('existing training history and unrelated catalog rows are untouched');
  });
});
