-- Replaces the GiST trigram indexes on the catalog's name and tag search with GIN indexes.
-- Measured on a copy of the catalog (3.2M products, default PostgreSQL memory settings) with the production search
-- pipeline over 52 cases: median 1100 ms -> 82 ms, p95 2808 ms -> 310 ms, slowest 3214 ms -> 403 ms, and no query
-- over one second (previously 29). Common words (milk, chicken, water, cheese, ...) stay under 310 ms. Results match.
-- The GiST index was chosen earlier for distance-ordered KNN. The production query sorts by match tier before distance,
-- so the planner never used KNN: it filters with the index and sorts the matched rows (EXPLAIN on production shows
-- Sort over Bitmap Heap Scan). GIN does the same filtering faster.
-- Built CONCURRENTLY: on the copy the build took 65 s while writes averaged 0.9 ms and reads 35 ms, with no failures.
--
-- A failed build can leave an invalid index, so each index is dropped with IF EXISTS before it is created again.
SET lock_timeout = '10s';

DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_gin_idx;
CREATE INDEX CONCURRENTLY food_catalog_search_gin_idx
    ON food_catalog_products USING GIN (search_text gin_trgm_ops);

DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_tags_gin_idx;
CREATE INDEX CONCURRENTLY food_catalog_search_tags_gin_idx
    ON food_catalog_products USING GIN (search_tags gin_trgm_ops);

-- The GiST indexes are no longer used by the search; the spelling vocabulary keeps its own GiST index.
DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_gist_idx;
DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_tags_gist_idx;
