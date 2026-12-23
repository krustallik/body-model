-- CreateTable
CREATE TABLE "TrainingCalendarNote" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "note" VARCHAR(500) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TrainingCalendarNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TrainingCalendarNote_profileId_date_idx" ON "TrainingCalendarNote"("profileId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingCalendarNote_profileId_date_key" ON "TrainingCalendarNote"("profileId", "date");

-- AddForeignKey
ALTER TABLE "TrainingCalendarNote" ADD CONSTRAINT "TrainingCalendarNote_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
