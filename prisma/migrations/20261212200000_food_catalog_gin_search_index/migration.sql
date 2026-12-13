-- GIN trigram index for the catalog name search; replaces the GiST index in the next migrations.
-- Measured on a copy of the catalog (3.2M products, default PostgreSQL memory settings) with the production search
-- pipeline: median 1100 ms -> 82 ms, p95 2808 ms -> 310 ms, slowest 3214 ms -> 403 ms, same results.
-- The production query sorts by match tier before distance, so the GiST KNN path was never used.
-- Built CONCURRENTLY, so reads and writes continue. One statement per migration: Prisma runs a multi-statement
-- file in one transaction, where CONCURRENTLY is not allowed. If a build fails, the index is left INVALID; drop it
-- with DROP INDEX CONCURRENTLY IF EXISTS food_catalog_search_gin_idx before redeploying.
CREATE INDEX CONCURRENTLY food_catalog_search_gin_idx
    ON food_catalog_products USING GIN (search_text gin_trgm_ops);
