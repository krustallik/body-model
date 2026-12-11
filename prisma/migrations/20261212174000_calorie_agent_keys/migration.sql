-- Keys for AI agents that may only add quick calorie entries (one profile each, revocable). The table is read and
-- written with SQL in src/modules/calorie-diary/calorie-agent-keys.ts; the key itself is shown once and stored as a hash.
CREATE TABLE "CalorieAgentKey" (
    "id" VARCHAR(36) NOT NULL,
    "profileId" INTEGER NOT NULL,
    "lookupId" VARCHAR(24) NOT NULL,
    "secretHash" VARCHAR(64) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CalorieAgentKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CalorieAgentKey_lookupId_key" ON "CalorieAgentKey"("lookupId");
CREATE INDEX "CalorieAgentKey_profileId_revokedAt_idx" ON "CalorieAgentKey"("profileId", "revokedAt");

ALTER TABLE "CalorieAgentKey" ADD CONSTRAINT "CalorieAgentKey_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
