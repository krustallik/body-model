-- The trigger change only affects future source writes. Invalidate persisted
-- V7 results once so every profile is rebuilt from its earliest stored date.
DO $bodycast_v7_profile_invalidation$
DECLARE
  affected RECORD;
BEGIN
  FOR affected IN
    SELECT "profileId" AS profile_id, MIN("date") AS earliest_date
    FROM "PhysiologyV7DailyResult"
    GROUP BY "profileId"
    ORDER BY "profileId"
  LOOP
    PERFORM physiology_v7_invalidate(affected.profile_id, affected.earliest_date);
  END LOOP;
END
$bodycast_v7_profile_invalidation$;
