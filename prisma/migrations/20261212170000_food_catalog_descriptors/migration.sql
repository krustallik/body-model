-- Descriptive facts that tell similar catalog products apart. All columns are additive and optional:
-- existing rows stay valid and are filled by the catalog loader (scripts/nutrition/load-food-catalog.ts).
ALTER TABLE food_catalog_products
  ADD COLUMN category TEXT,
  ADD COLUMN food_group TEXT,
  ADD COLUMN description TEXT,
  ADD COLUMN package_quantity TEXT,
  ADD COLUMN labels TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN ingredients TEXT,
  ADD COLUMN nutriscore CHAR(1),
  ADD COLUMN nova_group SMALLINT,
  ADD COLUMN popularity INTEGER NOT NULL DEFAULT 0;

ALTER TABLE food_catalog_products
  ADD CONSTRAINT food_catalog_nutriscore_grade CHECK (nutriscore IS NULL OR nutriscore IN ('a', 'b', 'c', 'd', 'e')),
  ADD CONSTRAINT food_catalog_nova_group_range CHECK (nova_group IS NULL OR nova_group BETWEEN 1 AND 4),
  ADD CONSTRAINT food_catalog_popularity_nonnegative CHECK (popularity >= 0);

-- A user's correction of a shared product is applied in place; the previous values are kept here so it can be audited or undone.
CREATE TABLE food_catalog_corrections (
    id BIGSERIAL PRIMARY KEY,
    product_id TEXT NOT NULL REFERENCES food_catalog_products(id) ON DELETE CASCADE,
    profile_id INTEGER REFERENCES "Profile"(id) ON DELETE SET NULL,
    previous JSONB NOT NULL,
    changed JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX food_catalog_corrections_product_idx ON food_catalog_corrections (product_id, created_at DESC);
