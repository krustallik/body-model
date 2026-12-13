-- Catalog products may also be measured per piece ('pc') or per serving ('sv').
-- The check is widened, not replaced by a stricter one; existing rows already satisfy it.
ALTER TABLE food_catalog_products DROP CONSTRAINT IF EXISTS food_catalog_products_unit_check;
ALTER TABLE food_catalog_products ADD CONSTRAINT food_catalog_products_unit_check CHECK (unit IN ('g', 'ml', 'pc', 'sv')) NOT VALID;
ALTER TABLE food_catalog_products VALIDATE CONSTRAINT food_catalog_products_unit_check;
