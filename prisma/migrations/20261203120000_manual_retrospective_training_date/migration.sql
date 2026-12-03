-- Manual retrospective Training entries store a calendar date, never an
-- inferred workout start/end instant. Existing Garmin RETROSPECTIVE rows stay
-- unchanged and continue to be distinguished by matchedWorkoutId.
ALTER TABLE "StrengthDiarySession"
  ADD COLUMN "trainingLocalDate" VARCHAR(10);

ALTER TABLE "StrengthDiarySession"
  ADD CONSTRAINT "StrengthDiarySession_manual_retrospective_date_check"
  CHECK (
    ("entryMode" = 'MANUAL_RETROSPECTIVE'
      AND "trainingLocalDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "webStartedAt" IS NULL
      AND "webEndedAt" IS NULL
      AND "effectiveAccountingAt" IS NULL
      AND "matchedWorkoutId" IS NULL
      AND "matchStatus" = 'UNMATCHED'
      AND "matchMethod" = 'MANUAL')
    OR ("entryMode" <> 'MANUAL_RETROSPECTIVE' AND "trainingLocalDate" IS NULL)
  );

CREATE INDEX "StrengthDiarySession_profileId_trainingLocalDate_idx"
  ON "StrengthDiarySession"("profileId", "trainingLocalDate");
