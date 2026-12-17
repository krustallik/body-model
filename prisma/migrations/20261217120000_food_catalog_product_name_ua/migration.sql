-- Ukrainian display names for reference catalog products (USDA generic foods first). Filled from a reviewed translation
-- file by scripts/nutrition/load-food-name-ua.ts. A product without a row keeps its original name and is shown in grey.
-- Additive only: no existing table or row changes. Entries in the diary keep the name they were logged with.
CREATE TABLE food_catalog_product_name_ua (
    product_id TEXT NOT NULL REFERENCES food_catalog_products (id) ON DELETE CASCADE,
    name_ua TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    PRIMARY KEY (product_id),
    CONSTRAINT food_catalog_product_name_ua_nonblank CHECK (btrim(name_ua) <> ''),
    CONSTRAINT food_catalog_product_name_ua_length CHECK (char_length(name_ua) <= 200)
);
