-- A Health sync repeats several stored days in every packet. Two triggers
-- advanced the model generation for such a repeat and made a freshly published
-- model stale although no value had changed.
SET LOCAL lock_timeout = '5s';

-- "UPDATE OF column" fires when the column is assigned, also with the same
-- value. Fire only when a model input really differs.
CREATE OR REPLACE TRIGGER "DailyHealthData_v7_invalidate_update"
AFTER UPDATE OF "date", "weightKg", "bodyFatPercent", "caloriesKcal", "proteinG", "fatG", "carbsG", "steps", "walkingDistanceKm", "workoutFeedObserved", "profileId"
ON "DailyHealthData" FOR EACH ROW
WHEN (
  (OLD."date", OLD."weightKg", OLD."bodyFatPercent", OLD."caloriesKcal", OLD."proteinG", OLD."fatG", OLD."carbsG", OLD."steps", OLD."walkingDistanceKm", OLD."workoutFeedObserved", OLD."profileId")
  IS DISTINCT FROM
  (NEW."date", NEW."weightKg", NEW."bodyFatPercent", NEW."caloriesKcal", NEW."proteinG", NEW."fatG", NEW."carbsG", NEW."steps", NEW."walkingDistanceKm", NEW."workoutFeedObserved", NEW."profileId")
)
EXECUTE FUNCTION physiology_v7_daily_source_trigger();

-- Every sync stores an immutable snapshot, so an insert is not evidence of a
-- change. The Health repository, the only writer of snapshots, compares the new
-- snapshot with the stored ones and invalidates in the same transaction. The
-- trigger keeps its name and still covers deletion. Application versions before
-- this change invalidate on every sync themselves, so they stay correct.
CREATE OR REPLACE TRIGGER "HealthSyncSnapshot_v7_invalidate_insert_delete"
AFTER DELETE ON "HealthSyncSnapshot"
FOR EACH ROW EXECUTE FUNCTION physiology_v7_daily_source_trigger();
