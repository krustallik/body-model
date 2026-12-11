CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE food_catalog_products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brand TEXT,
    barcode TEXT,
    unit TEXT NOT NULL CHECK (unit IN ('g', 'ml')),
    calories_kcal DOUBLE PRECISION,
    protein_g DOUBLE PRECISION,
    fat_g DOUBLE PRECISION,
    carbs_g DOUBLE PRECISION,
    source_id TEXT NOT NULL,
    source_record_id TEXT NOT NULL,
    source_version TEXT NOT NULL,
    source_updated_at TIMESTAMPTZ NOT NULL,
    countries TEXT[] NOT NULL DEFAULT '{}',
    source_country_tags TEXT[] NOT NULL DEFAULT '{}',
    source_barcode TEXT,
    quality_flags TEXT[] NOT NULL DEFAULT '{}',
    search_text TEXT NOT NULL,
    profile_id INTEGER REFERENCES "Profile"(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT food_catalog_source_record_unique UNIQUE (source_id, source_record_id),
    CONSTRAINT food_catalog_nonnegative_nutrients CHECK (
      (calories_kcal IS NULL OR calories_kcal >= 0) AND
      (protein_g IS NULL OR protein_g >= 0) AND
      (fat_g IS NULL OR fat_g >= 0) AND
      (carbs_g IS NULL OR carbs_g >= 0)
    )
);

CREATE INDEX food_catalog_barcode_idx ON food_catalog_products (barcode) WHERE barcode IS NOT NULL;
CREATE INDEX food_catalog_name_prefix_idx ON food_catalog_products (search_text text_pattern_ops);
CREATE INDEX food_catalog_search_trgm_idx ON food_catalog_products USING GIN (search_text gin_trgm_ops);
CREATE INDEX food_catalog_profile_idx ON food_catalog_products (profile_id) WHERE profile_id IS NOT NULL;
CREATE INDEX food_catalog_source_idx ON food_catalog_products (source_id, source_version);
