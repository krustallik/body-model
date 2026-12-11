ALTER TABLE "Profile"
ADD COLUMN "calorieSourcePriority" VARCHAR(16) NOT NULL DEFAULT 'phone';

CREATE TABLE "CalorieDiaryEntry" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "brand" VARCHAR(120),
    "barcode" VARCHAR(32),
    "amount" DOUBLE PRECISION NOT NULL,
    "unit" VARCHAR(2) NOT NULL,
    "basisAmount" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "caloriesKcalPer100" DOUBLE PRECISION,
    "proteinGPer100" DOUBLE PRECISION,
    "fatGPer100" DOUBLE PRECISION,
    "carbsGPer100" DOUBLE PRECISION,
    "source" VARCHAR(24) NOT NULL DEFAULT 'manual',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "CalorieDiaryEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CalorieDiaryOperation" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "idempotencyKey" VARCHAR(36) NOT NULL,
    "requestDigest" VARCHAR(64) NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CalorieDiaryOperation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CalorieDiaryEntry_profileId_id_key" ON "CalorieDiaryEntry"("profileId", "id");
CREATE INDEX "CalorieDiaryEntry_profileId_date_id_idx" ON "CalorieDiaryEntry"("profileId", "date", "id");
CREATE UNIQUE INDEX "CalorieDiaryOperation_profileId_idempotencyKey_key" ON "CalorieDiaryOperation"("profileId", "idempotencyKey");

ALTER TABLE "CalorieDiaryEntry" ADD CONSTRAINT "CalorieDiaryEntry_profileId_fkey"
FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CalorieDiaryOperation" ADD CONSTRAINT "CalorieDiaryOperation_profileId_fkey"
FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TRIGGER calorie_diary_v7_source_invalidation
AFTER INSERT OR DELETE OR UPDATE OF "profileId", "date", "amount", "caloriesKcalPer100", "proteinGPer100", "fatGPer100", "carbsGPer100"
ON "CalorieDiaryEntry" FOR EACH ROW EXECUTE FUNCTION physiology_v7_daily_source_trigger();

CREATE FUNCTION calorie_source_priority_v7_invalidation()
RETURNS TRIGGER AS $$
DECLARE affected_date VARCHAR(10);
BEGIN
  IF NEW."calorieSourcePriority" IS DISTINCT FROM OLD."calorieSourcePriority" THEN
    SELECT MIN("date") INTO affected_date
    FROM "CalorieDiaryEntry"
    WHERE "profileId" = NEW."id";
    IF affected_date IS NOT NULL THEN
      PERFORM physiology_v7_invalidate(NEW."id", affected_date);
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER profile_calorie_source_v7_invalidation
AFTER UPDATE OF "calorieSourcePriority" ON "Profile"
FOR EACH ROW EXECUTE FUNCTION calorie_source_priority_v7_invalidation();
