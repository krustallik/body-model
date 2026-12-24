-- Trainer access: an opt-in trainer mode, one-time invitation codes, and connections a trainee agreed to.
-- Additive only: a column with a constant default and two new tables.
ALTER TABLE "Profile" ADD COLUMN "trainerMode" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "TrainerInvite" (
    "id" VARCHAR(36) NOT NULL,
    "trainerProfileId" INTEGER NOT NULL,
    "codeHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),

    CONSTRAINT "TrainerInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrainerInvite_codeHash_key" ON "TrainerInvite"("codeHash");
CREATE INDEX "TrainerInvite_trainerProfileId_expiresAt_idx" ON "TrainerInvite"("trainerProfileId", "expiresAt");

ALTER TABLE "TrainerInvite" ADD CONSTRAINT "TrainerInvite_trainerProfileId_fkey" FOREIGN KEY ("trainerProfileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TrainerLink" (
    "id" VARCHAR(36) NOT NULL,
    "trainerProfileId" INTEGER NOT NULL,
    "traineeProfileId" INTEGER NOT NULL,
    "consentVersion" VARCHAR(40) NOT NULL,
    "connectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrainerLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TrainerLink_not_self_check" CHECK ("trainerProfileId" <> "traineeProfileId")
);

CREATE UNIQUE INDEX "TrainerLink_traineeProfileId_key" ON "TrainerLink"("traineeProfileId");
CREATE INDEX "TrainerLink_trainerProfileId_idx" ON "TrainerLink"("trainerProfileId");

ALTER TABLE "TrainerLink" ADD CONSTRAINT "TrainerLink_trainerProfileId_fkey" FOREIGN KEY ("trainerProfileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TrainerLink" ADD CONSTRAINT "TrainerLink_traineeProfileId_fkey" FOREIGN KEY ("traineeProfileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
