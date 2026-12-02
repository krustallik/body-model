ALTER TABLE "Profile"
ADD COLUMN "healthSyncPreferences" JSONB NOT NULL DEFAULT '{"weight":true,"bodyFatPercent":true,"calories":true,"protein":true,"fat":true,"carbs":true,"steps":true,"walkingSpeed":true,"walkingDistance":true,"trainingMinutes":true,"sleepDuration":true,"restingHeartRate":true,"watchForStrengthTraining":true}'::jsonb;
