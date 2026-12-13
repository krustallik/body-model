-- Secondary search text: category, food group, description and labels. Name and brand (search_text) always rank first;
-- these words only find a product that no name or brand matches. The column is filled from the descriptive facts here
-- and kept current by the catalog loader.
ALTER TABLE food_catalog_products ADD COLUMN search_tags TEXT;

UPDATE food_catalog_products
SET search_tags = NULLIF(trim(regexp_replace(
  lower(concat_ws(' ', category, food_group, description, array_to_string(labels, ' '))),
  '[^[:alnum:]]+', ' ', 'g')), '')
WHERE category IS NOT NULL OR food_group IS NOT NULL OR description IS NOT NULL OR cardinality(labels) > 0;

CREATE INDEX food_catalog_search_tags_gist_idx ON food_catalog_products USING gist (search_tags gist_trgm_ops (siglen='64'));
