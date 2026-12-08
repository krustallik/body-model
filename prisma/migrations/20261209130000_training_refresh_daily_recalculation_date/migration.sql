-- Local calendar date of the last scheduled daily model recalculation per profile.
ALTER TABLE "TrainingRefreshJob" ADD COLUMN "dailyRecalculationLocalDate" VARCHAR(10);
