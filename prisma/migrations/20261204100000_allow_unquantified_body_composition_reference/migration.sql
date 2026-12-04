-- A report can preserve measured values even when no defensible marginal
-- standard uncertainty is available for that device/model and measurement.
-- Existing quantified rows remain unchanged.
ALTER TABLE "BodyCompositionReferenceMeasurement"
  ALTER COLUMN "weightUncertaintyKg" DROP NOT NULL,
  ALTER COLUMN "bodyFatUncertaintyPercentagePoints" DROP NOT NULL;

ALTER TABLE "BodyCompositionReferenceMeasurement"
  DROP CONSTRAINT "BodyCompositionReferenceMeasurement_uncertainty_basis_check",
  ADD CONSTRAINT "BodyCompositionReferenceMeasurement_uncertainty_basis_check"
    CHECK ("uncertaintyBasis" IN ('device-reported', 'published-study', 'operator-estimate', 'unquantified')),
  ADD CONSTRAINT "BodyCompositionReferenceMeasurement_uncertainty_presence_check"
    CHECK (
      ("uncertaintyBasis" = 'unquantified'
        AND "weightUncertaintyKg" IS NULL
        AND "bodyFatUncertaintyPercentagePoints" IS NULL)
      OR
      ("uncertaintyBasis" <> 'unquantified'
        AND "weightUncertaintyKg" IS NOT NULL
        AND "bodyFatUncertaintyPercentagePoints" IS NOT NULL)
    );
