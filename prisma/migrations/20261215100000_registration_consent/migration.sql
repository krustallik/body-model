-- Record which registration consent text a user accepted, and when.
ALTER TABLE "User" ADD COLUMN "registrationConsentVersion" VARCHAR(40),
ADD COLUMN "registrationConsentAcceptedAt" TIMESTAMP(3);
