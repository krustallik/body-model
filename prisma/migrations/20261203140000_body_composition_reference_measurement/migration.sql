CREATE TABLE "BodyCompositionReferenceMeasurement" (
  "id" SERIAL NOT NULL,
  "profileId" INTEGER NOT NULL,
  "measuredOn" DATE NOT NULL,
  "enteredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "source" VARCHAR(16) NOT NULL DEFAULT 'INBODY',
  "deviceModel" VARCHAR(80) NOT NULL,
  "deviceModelKey" VARCHAR(80) NOT NULL,
  "protocolNotes" VARCHAR(500),
  "weightKg" DECIMAL(7,3) NOT NULL,
  "bodyFatPercent" DECIMAL(6,3) NOT NULL,
  "weightUncertaintyKg" DECIMAL(7,3) NOT NULL,
  "bodyFatUncertaintyPercentagePoints" DECIMAL(6,3) NOT NULL,
  "uncertaintyBasis" VARCHAR(32) NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,

  CONSTRAINT "BodyCompositionReferenceMeasurement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BodyCompositionReferenceMeasurement_profileId_fkey"
    FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BodyCompositionReferenceMeasurement_source_check"
    CHECK ("source" = 'INBODY'),
  CONSTRAINT "BodyCompositionReferenceMeasurement_device_model_check"
    CHECK (length(btrim("deviceModel")) > 0 AND "deviceModelKey" = lower(btrim("deviceModel"))),
  CONSTRAINT "BodyCompositionReferenceMeasurement_weight_check"
    CHECK ("weightKg" > 0 AND "weightKg" <= 1000),
  CONSTRAINT "BodyCompositionReferenceMeasurement_body_fat_check"
    CHECK ("bodyFatPercent" >= 0 AND "bodyFatPercent" <= 100),
  CONSTRAINT "BodyCompositionReferenceMeasurement_weight_uncertainty_check"
    CHECK ("weightUncertaintyKg" > 0 AND "weightUncertaintyKg" <= 1000),
  CONSTRAINT "BodyCompositionReferenceMeasurement_body_fat_uncertainty_check"
    CHECK ("bodyFatUncertaintyPercentagePoints" > 0 AND "bodyFatUncertaintyPercentagePoints" <= 100),
  CONSTRAINT "BodyCompositionReferenceMeasurement_uncertainty_basis_check"
    CHECK ("uncertaintyBasis" IN ('device-reported', 'published-study', 'operator-estimate')),
  CONSTRAINT "BodyCompositionReferenceMeasurement_schema_version_check"
    CHECK ("schemaVersion" = 1)
);

CREATE UNIQUE INDEX "BodyCompositionReferenceMeasurement_profileId_measuredOn_deviceModelKey_key"
  ON "BodyCompositionReferenceMeasurement"("profileId", "measuredOn", "deviceModelKey");
CREATE INDEX "BodyCompositionReferenceMeasurement_profileId_enteredAt_idx"
  ON "BodyCompositionReferenceMeasurement"("profileId", "enteredAt");
