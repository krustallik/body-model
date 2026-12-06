ALTER TABLE "BodyCompositionReferenceMeasurement"
ADD COLUMN "reportData" JSONB;

ALTER TABLE "BodyCompositionReferenceMeasurement"
  DROP CONSTRAINT "BodyCompositionReferenceMeasurement_schema_version_check",
  ADD CONSTRAINT "BodyCompositionReferenceMeasurement_schema_version_check"
    CHECK (
      ("schemaVersion" = 1 AND "reportData" IS NULL)
      OR ("schemaVersion" = 2 AND "reportData" IS NOT NULL)
    );
