-- The GiST tag index is no longer used by the search (the GIN index above serves it).
DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_tags_gist_idx;
