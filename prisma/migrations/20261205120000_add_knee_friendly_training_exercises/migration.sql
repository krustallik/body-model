-- Add six catalog variants; existing training history and unrelated catalog rows are untouched.
-- Resolve by stable key or exact name and fail on conflicting identities.
DO $$
DECLARE
  exercise RECORD;
  catalog_by_key_id INTEGER;
  catalog_by_key_name VARCHAR(200);
  catalog_by_name_id INTEGER;
  catalog_by_name_key VARCHAR(80);
BEGIN
  -- The legacy-owner catalog exists only when Profile 1 is present. Fresh/public-registration
  -- databases may have no profiles at migration time; new profiles receive canonical rows
  -- through the existing profile-provisioning path.
  IF EXISTS (SELECT 1 FROM "Profile" WHERE "id" = 1) THEN
  FOR exercise IN
    SELECT * FROM (VALUES
      ('chair_sit_to_stand', 'Вставання зі стільця'),
      ('standing_hip_abduction_short_loop_band', 'Відведення стегна стоячи з короткою еластичною петлею'),
      ('side_lying_hip_abduction_short_loop_band', 'Відведення стегна лежачи на боці з короткою еластичною петлею'),
      ('supported_shallow_reverse_lunge', 'Неглибокий зворотний випад з опорою'),
      ('seated_knee_extension_self_resisted_loop_band', 'Розгинання коліна сидячи з опором короткої петлі іншою ногою'),
      ('supported_standing_calf_raise', 'Підйом на носки стоячи з опорою')
    ) AS supported("stableKey", "name")
  LOOP
    SELECT "id", "name"
      INTO catalog_by_key_id, catalog_by_key_name
      FROM "ExerciseCatalog"
     WHERE "profileId" = 1 AND "stableKey" = exercise."stableKey";

    SELECT "id", "stableKey"
      INTO catalog_by_name_id, catalog_by_name_key
      FROM "ExerciseCatalog"
     WHERE "profileId" = 1 AND "name" = exercise."name"
     FOR UPDATE;

    IF catalog_by_key_id IS NOT NULL THEN
      IF catalog_by_key_name <> exercise."name" THEN
        RAISE EXCEPTION 'ExerciseCatalog name conflict for canonical exercise %', exercise."stableKey";
      END IF;
      IF catalog_by_name_id IS NOT NULL AND catalog_by_name_id <> catalog_by_key_id THEN
        RAISE EXCEPTION 'ExerciseCatalog stableKey/name rows conflict for canonical exercise %', exercise."stableKey";
      END IF;
      UPDATE "ExerciseCatalog"
         SET "isActive" = TRUE, "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = catalog_by_key_id;
    ELSIF catalog_by_name_id IS NOT NULL THEN
      IF catalog_by_name_key IS NOT NULL AND catalog_by_name_key <> exercise."stableKey" THEN
        RAISE EXCEPTION 'ExerciseCatalog stableKey conflict for canonical exercise %', exercise."stableKey";
      END IF;
      IF EXISTS (
        SELECT 1 FROM "ProgramExercise" WHERE "exerciseCatalogId" = catalog_by_name_id
      ) OR EXISTS (
        SELECT 1 FROM "StrengthSessionExercise" WHERE "sourceExerciseCatalogId" = catalog_by_name_id
      ) THEN
        RAISE EXCEPTION 'ExerciseCatalog canonical identity migration requires an unreferenced legacy row for %', exercise."stableKey";
      END IF;
      UPDATE "ExerciseCatalog"
         SET "stableKey" = exercise."stableKey", "isActive" = TRUE, "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = catalog_by_name_id;
    ELSE
      INSERT INTO "ExerciseCatalog" ("profileId", "name", "stableKey", "isActive", "createdAt", "updatedAt")
      VALUES (1, exercise."name", exercise."stableKey", TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    END IF;
  END LOOP;
  END IF;
END $$;
