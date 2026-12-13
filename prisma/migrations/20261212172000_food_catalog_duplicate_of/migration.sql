-- Reference products that are the same food under another barcode (same name, brand, unit and nutrition) stay in the
-- catalog so a scan of their barcode still finds them, but point at one representative and are left out of text search.
-- The catalog loader fills this column after an import (scripts/nutrition/load-food-catalog.ts, mark-duplicates step).
ALTER TABLE food_catalog_products
  ADD COLUMN duplicate_of TEXT REFERENCES food_catalog_products (id) ON DELETE SET NULL;

CREATE INDEX food_catalog_duplicate_of_idx ON food_catalog_products (duplicate_of) WHERE duplicate_of IS NOT NULL;
