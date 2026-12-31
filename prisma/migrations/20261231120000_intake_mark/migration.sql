-- The person's rough note "how much did you eat" for a day without a food record. Additive only: one new table.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "IntakeMark" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "level" VARCHAR(16) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IntakeMark_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IntakeMark_level_check" CHECK ("level" IN ('less', 'usual', 'more', 'much-more'))
);

CREATE UNIQUE INDEX "IntakeMark_profileId_date_key" ON "IntakeMark"("profileId", "date");

ALTER TABLE "IntakeMark" ADD CONSTRAINT "IntakeMark_profileId_fkey"
FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A mark changes what the model assumes for that day, like a food record does.
CREATE TRIGGER intake_mark_v7_source_invalidation
AFTER INSERT OR UPDATE OR DELETE ON "IntakeMark"
FOR EACH ROW EXECUTE FUNCTION physiology_v7_daily_source_trigger();
