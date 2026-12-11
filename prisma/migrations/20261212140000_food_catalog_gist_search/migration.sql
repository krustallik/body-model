-- GiST supports both trigram filtering and KNN ORDER BY distance, which the
-- catalog adapter uses for typo-tolerant single- and multi-token searches.
CREATE INDEX food_catalog_search_gist_idx
    ON food_catalog_products USING GIST (search_text gist_trgm_ops(siglen=64));

-- The prior GIN trigram index cannot accelerate KNN ordering. The GiST index
-- covers %, <%, LIKE and KNN distance operations; the separate prefix B-tree
-- remains for short/prefix queries.
DROP INDEX food_catalog_search_trgm_idx;
