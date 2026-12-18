ALTER TABLE "CalorieAgentKey"
  ADD COLUMN "policyVersion" TEXT,
  ADD COLUMN "policyAcceptedAt" TIMESTAMPTZ(3);
ALTER TABLE "CalorieDiaryEntry" ADD COLUMN "catalogProductId" VARCHAR(240);
