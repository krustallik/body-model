-- Named household and piece portions for catalog products, expressed in the product's own unit (g or ml).
CREATE TABLE food_catalog_portions (
    product_id TEXT NOT NULL REFERENCES food_catalog_products (id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL,
    label TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (product_id, sort_order),
    CONSTRAINT food_catalog_portions_sort_nonnegative CHECK (sort_order >= 0),
    CONSTRAINT food_catalog_portions_label_length CHECK (char_length(label) BETWEEN 1 AND 120),
    CONSTRAINT food_catalog_portions_amount_positive CHECK (amount > 0 AND amount <= 100000)
);

-- A diary entry keeps the portion it was logged with. Its amount stays in grams or millilitres.
ALTER TABLE "CalorieDiaryEntry"
  ADD COLUMN "portionLabel" VARCHAR(120),
  ADD COLUMN "portionAmount" DOUBLE PRECISION,
  ADD COLUMN "portionCount" DOUBLE PRECISION,
  ADD CONSTRAINT "CalorieDiaryEntry_portion_complete" CHECK (
    ("portionLabel" IS NULL AND "portionAmount" IS NULL AND "portionCount" IS NULL) OR
    ("portionLabel" IS NOT NULL AND "portionAmount" IS NOT NULL AND "portionCount" IS NOT NULL)
  );
