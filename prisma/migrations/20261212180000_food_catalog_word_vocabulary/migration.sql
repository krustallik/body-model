-- Spelling correction vocabulary: every distinct word of a visible product name (3+ letters) with how many products use it.
-- Search corrects a typed word against this table before similarity search runs on the 3M-row catalog. Derived data:
-- the catalog loader rebuilds it after each import (scripts/nutrition/load-food-catalog.ts), so it is never edited by hand.
CREATE TABLE food_catalog_word_vocabulary (
  word TEXT NOT NULL,
  freq INTEGER NOT NULL,

  CONSTRAINT food_catalog_word_vocabulary_pkey PRIMARY KEY (word),
  CONSTRAINT food_catalog_word_vocabulary_freq_check CHECK (freq > 0)
);

INSERT INTO food_catalog_word_vocabulary (word, freq)
SELECT word, count(*)::integer
FROM food_catalog_products, regexp_split_to_table(search_text, '[^a-z0-9]+') AS word
WHERE duplicate_of IS NULL AND length(word) >= 3
GROUP BY word;

CREATE INDEX food_catalog_word_vocabulary_gist_idx ON food_catalog_word_vocabulary USING gist (word gist_trgm_ops);
