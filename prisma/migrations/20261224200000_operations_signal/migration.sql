-- Signals about the program itself: repeated server errors and the time of the last backup and worker sign of life.
-- Additive only: one new table without a link to a person's data.
CREATE TABLE "OperationsSignal" (
    "name" VARCHAR(160) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "occurrences" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastDetail" VARCHAR(300),
    "notifiedAt" TIMESTAMPTZ(3),

    CONSTRAINT "OperationsSignal_pkey" PRIMARY KEY ("name"),
    CONSTRAINT "OperationsSignal_kind_check" CHECK ("kind" IN ('error', 'heartbeat'))
);
