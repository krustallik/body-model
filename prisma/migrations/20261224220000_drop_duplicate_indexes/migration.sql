-- Each of these indexes repeats the first columns of a unique index on the same table, so the unique
-- index answers the same queries. Every insert and update paid for both.
-- Compatible with the running app: no query, constraint or foreign key depends on an index name.
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS "DailyModelState_episodeId_date_idx";
DROP INDEX IF EXISTS "HeartRateSample_profileId_timestamp_idx";
DROP INDEX IF EXISTS "ModelEpisode_profileId_idx";
DROP INDEX IF EXISTS "ModelUnknownInterval_episodeId_startDate_idx";
DROP INDEX IF EXISTS "PhysiologyV7DailyResult_profileId_date_idx";
DROP INDEX IF EXISTS "RestingHeartRateSample_profileId_timestamp_idx";
DROP INDEX IF EXISTS "SleepSegment_profileId_startAt_idx";
DROP INDEX IF EXISTS "StrengthSessionExercise_sessionId_idx";
DROP INDEX IF EXISTS "StrengthSet_sessionExerciseId_idx";
DROP INDEX IF EXISTS "TrainingCalendarNote_profileId_date_idx";
DROP INDEX IF EXISTS "UnifiedExperimentalPhysiologyState_profileId_date_idx";
