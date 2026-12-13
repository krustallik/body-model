-- Meal slot for diary entries. Existing entries have no recorded meal, so they land in the snack group.
ALTER TABLE "CalorieDiaryEntry"
ADD COLUMN "mealSlot" VARCHAR(16) NOT NULL DEFAULT 'snack';

-- Personal nutrition targets. Only the fields of the chosen mode are set; the rest stay NULL.
ALTER TABLE "Profile"
ADD COLUMN "nutritionGoalMode" VARCHAR(16),
ADD COLUMN "calorieGoalKcal" DOUBLE PRECISION,
ADD COLUMN "proteinGoalPercent" DOUBLE PRECISION,
ADD COLUMN "fatGoalPercent" DOUBLE PRECISION,
ADD COLUMN "carbsGoalPercent" DOUBLE PRECISION,
ADD COLUMN "proteinGoalG" DOUBLE PRECISION,
ADD COLUMN "fatGoalG" DOUBLE PRECISION,
ADD COLUMN "carbsGoalG" DOUBLE PRECISION;
