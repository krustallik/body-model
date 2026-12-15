-- Food-product glossary: every source word (normalized like catalog search text) with its Ukrainian translation and a
-- status (ok | check | skip). A Ukrainian search word is translated to the source word, then the catalog is searched.
-- Filled only by scripts/nutrition/load-food-word-translation.ts from the reviewed glossary. This migration creates
-- empty tables, so applying it changes no search result.
CREATE TABLE food_word_translation (
  word TEXT NOT NULL,
  lang VARCHAR(8) NOT NULL,
  ua TEXT NOT NULL,
  status VARCHAR(8) NOT NULL,
  freq INTEGER NOT NULL DEFAULT 0,

  CONSTRAINT food_word_translation_pkey PRIMARY KEY (word, lang),
  CONSTRAINT food_word_translation_status_check CHECK (status IN ('ok', 'check', 'skip')),
  CONSTRAINT food_word_translation_ok_check CHECK (status <> 'ok' OR ua <> ''),
  CONSTRAINT food_word_translation_freq_check CHECK (freq >= 0)
);

-- Ukrainian words for typo correction and prefix search: single words of the translated phrases, with how often the
-- source words behind them occur. Derived data: the loader rebuilds it after every import, never edited by hand.
CREATE TABLE food_word_translation_ua_vocab (
  word TEXT NOT NULL,
  freq INTEGER NOT NULL,

  CONSTRAINT food_word_translation_ua_vocab_pkey PRIMARY KEY (word),
  CONSTRAINT food_word_translation_ua_vocab_freq_check CHECK (freq > 0)
);
