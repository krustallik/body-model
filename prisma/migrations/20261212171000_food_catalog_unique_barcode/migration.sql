-- One barcode, one product. A GTIN is the same product however it is written (UPC-A 12 digits, EAN-13 with a leading
-- zero, GTIN-14), so identity ignores leading zeros. Existing groups of products that share a barcode are merged first:
-- the best record is kept (a user's correction, then the one with the most descriptive facts, then Open Food Facts,
-- then the lowest id), it fills its own blanks from the others, and the others are removed. Names, portions and
-- descriptors that the kept record lacks are taken from the removed ones.
-- A barcode of only zeros identifies nothing.
UPDATE food_catalog_products SET barcode = NULL WHERE barcode IS NOT NULL AND ltrim(barcode, '0') = '';

CREATE TEMP TABLE food_barcode_ranked AS
SELECT id, ltrim(barcode, '0') AS gtin_key,
       row_number() OVER (
         PARTITION BY ltrim(barcode, '0')
         ORDER BY ('user-corrected' = ANY(quality_flags)) DESC,
                  (profile_id IS NULL) DESC,
                  ((category IS NOT NULL)::int + (description IS NOT NULL)::int + (ingredients IS NOT NULL)::int + (nova_group IS NOT NULL)::int) DESC,
                  (source_id = 'openfoodfacts') DESC,
                  id
       ) AS rn
FROM food_catalog_products
WHERE barcode IS NOT NULL;

CREATE INDEX ON food_barcode_ranked (gtin_key, rn);

UPDATE food_catalog_products AS kept SET
  brand = COALESCE(kept.brand, other.brand),
  category = COALESCE(kept.category, other.category),
  food_group = COALESCE(kept.food_group, other.food_group),
  description = COALESCE(kept.description, other.description),
  package_quantity = COALESCE(kept.package_quantity, other.package_quantity),
  ingredients = COALESCE(kept.ingredients, other.ingredients),
  nutriscore = COALESCE(kept.nutriscore, other.nutriscore),
  nova_group = COALESCE(kept.nova_group, other.nova_group),
  labels = CASE WHEN cardinality(kept.labels) = 0 THEN other.labels ELSE kept.labels END,
  popularity = GREATEST(kept.popularity, other.popularity)
FROM food_barcode_ranked first
JOIN food_barcode_ranked second ON second.gtin_key = first.gtin_key AND second.rn = 2
JOIN food_catalog_products other ON other.id = second.id
WHERE first.rn = 1 AND kept.id = first.id;

INSERT INTO food_catalog_portions (product_id, sort_order, label, amount)
SELECT first.id, portion.sort_order, portion.label, portion.amount
FROM food_barcode_ranked first
JOIN food_barcode_ranked second ON second.gtin_key = first.gtin_key AND second.rn = 2
JOIN food_catalog_portions portion ON portion.product_id = second.id
WHERE first.rn = 1
  AND NOT EXISTS (SELECT 1 FROM food_catalog_portions own WHERE own.product_id = first.id);

DELETE FROM food_catalog_products WHERE id IN (SELECT id FROM food_barcode_ranked WHERE rn > 1);

DROP TABLE food_barcode_ranked;

CREATE UNIQUE INDEX food_catalog_gtin_unique ON food_catalog_products ((ltrim(barcode, '0'))) WHERE barcode IS NOT NULL;
