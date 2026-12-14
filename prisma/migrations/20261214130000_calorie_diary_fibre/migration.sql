-- Optional fibre. Additive only: new nullable columns, a flag and a profile switch.
-- NULL means unknown, 0 means a measured zero; nothing here writes a zero for missing data.

-- The profile switch. Off by default; switching it off hides fibre and deletes nothing.
ALTER TABLE "Profile" ADD COLUMN "fibreTracking" BOOLEAN NOT NULL DEFAULT false;

-- Diary entries keep an immutable snapshot, like the other nutrients (per unit basis).
-- Entries that exist now were written without fibre accounting, hence the default of true.
ALTER TABLE "CalorieDiaryEntry"
  ADD COLUMN "fibreGPer100" DOUBLE PRECISION,
  ADD COLUMN "fibreUntracked" BOOLEAN NOT NULL DEFAULT true,
  ADD CONSTRAINT "CalorieDiaryEntry_fibre_nonnegative" CHECK ("fibreGPer100" IS NULL OR "fibreGPer100" >= 0);

-- Catalog products. Source rows get their value from the separate backfill; no value is invented here.
ALTER TABLE food_catalog_products
  ADD COLUMN fibre_g DOUBLE PRECISION,
  ADD COLUMN fibre_untracked BOOLEAN NOT NULL DEFAULT false;

-- Products users created before fibre existed were made without fibre accounting. A correction of a source product
-- never edited fibre, so source rows keep the value the backfill gives them and stay unmarked.
UPDATE food_catalog_products
SET fibre_untracked = TRUE
WHERE profile_id IS NOT NULL OR source_id = 'user';

ALTER TABLE food_catalog_products
  ADD CONSTRAINT food_catalog_fibre_nonnegative CHECK (fibre_g IS NULL OR fibre_g >= 0) NOT VALID;
ALTER TABLE food_catalog_products VALIDATE CONSTRAINT food_catalog_fibre_nonnegative;
