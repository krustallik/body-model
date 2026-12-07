BEGIN;

-- The prior deployed app never selects this new column. Keep the report-data
-- expansion atomic and bound any wait behind live readers/writers so an online
-- schema handoff either commits in full or leaves the old schema unchanged.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "BodyCompositionReferenceMeasurement"
ADD COLUMN "reportData" JSONB;

ALTER TABLE "BodyCompositionReferenceMeasurement"
  DROP CONSTRAINT "BodyCompositionReferenceMeasurement_schema_version_check",
  ADD CONSTRAINT "BodyCompositionReferenceMeasurement_schema_version_check"
    CHECK (
      ("schemaVersion" = 1 AND "reportData" IS NULL)
      OR ("schemaVersion" = 2 AND "reportData" IS NOT NULL)
    );

COMMIT;
