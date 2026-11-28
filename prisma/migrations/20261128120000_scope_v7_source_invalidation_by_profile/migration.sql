CREATE OR REPLACE FUNCTION physiology_v7_daily_source_trigger()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM physiology_v7_invalidate(NEW."profileId", NEW."date");
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM physiology_v7_invalidate(OLD."profileId", OLD."date");
  ELSIF OLD."profileId" IS DISTINCT FROM NEW."profileId" THEN
    PERFORM physiology_v7_invalidate(OLD."profileId", OLD."date");
    PERFORM physiology_v7_invalidate(NEW."profileId", NEW."date");
  ELSE
    PERFORM physiology_v7_invalidate(NEW."profileId", LEAST(NEW."date", OLD."date"));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER "DailyHealthData_v7_invalidate_update" ON "DailyHealthData";
CREATE TRIGGER "DailyHealthData_v7_invalidate_update"
AFTER UPDATE OF "date", "weightKg", "bodyFatPercent", "caloriesKcal", "proteinG", "fatG", "carbsG", "steps", "walkingDistanceKm", "workoutFeedObserved", "profileId"
ON "DailyHealthData" FOR EACH ROW EXECUTE FUNCTION physiology_v7_daily_source_trigger();

DROP TRIGGER "HealthSyncSnapshot_v7_invalidate_update" ON "HealthSyncSnapshot";
CREATE TRIGGER "HealthSyncSnapshot_v7_invalidate_update"
AFTER UPDATE OF "date", "receivedAt", "syncedAt", "steps", "profileId"
ON "HealthSyncSnapshot" FOR EACH ROW EXECUTE FUNCTION physiology_v7_daily_source_trigger();

CREATE OR REPLACE FUNCTION physiology_v7_workout_source_trigger()
RETURNS TRIGGER AS $$
DECLARE old_date VARCHAR(10); new_date VARCHAR(10); affected VARCHAR(10);
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT "date" INTO old_date FROM "DailyHealthData" WHERE "id" = OLD."dailyHealthDataId";
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT "date" INTO new_date FROM "DailyHealthData" WHERE "id" = NEW."dailyHealthDataId";
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM physiology_v7_invalidate(NEW."profileId", new_date);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM physiology_v7_invalidate(OLD."profileId", old_date);
  ELSIF OLD."profileId" IS DISTINCT FROM NEW."profileId" THEN
    PERFORM physiology_v7_invalidate(OLD."profileId", old_date);
    PERFORM physiology_v7_invalidate(NEW."profileId", new_date);
  ELSE
    affected := CASE WHEN old_date IS NULL THEN new_date WHEN new_date IS NULL THEN old_date ELSE LEAST(old_date, new_date) END;
    PERFORM physiology_v7_invalidate(NEW."profileId", affected);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER "Workout_v7_invalidate_update" ON "Workout";
CREATE TRIGGER "Workout_v7_invalidate_update"
AFTER UPDATE OF "dailyHealthDataId", "type", "startAt", "endAt", "durationMinutes", "profileId"
ON "Workout" FOR EACH ROW EXECUTE FUNCTION physiology_v7_workout_source_trigger();
