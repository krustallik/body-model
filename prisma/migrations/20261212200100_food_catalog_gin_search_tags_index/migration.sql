-- GIN trigram index for the catalog tag search (same reasoning and build rules as the name index).
-- If the build fails, drop the INVALID index with DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_tags_gin_idx.
CREATE INDEX CONCURRENTLY food_catalog_search_tags_gin_idx
    ON food_catalog_products USING GIN (search_tags gin_trgm_ops);
