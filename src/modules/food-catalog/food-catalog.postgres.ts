import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { FoodCatalogPortion, FoodCatalogProduct } from './food-catalog.types';
import { normalizeText } from './food-catalog-normalization';
import type { FoodCatalogSearchRepository } from './food-catalog-search';
import { chooseCorrection, type CorrectionCandidate } from './food-catalog-correction';
import { chooseUkrainianCorrection, UA_TYPO_RULE, type UkrainianCandidate } from './food-catalog-correction-ua';
import { hasCyrillic } from './food-word-translation';
import { UNITS } from "../calorie-diary/units";

type Queryable = Pick<PrismaClient, '$queryRaw'>;



// A product counts as verified while it comes from a reference dataset and nobody has corrected it.
// An agent-added product is not a reference dataset row, so it is never shown as verified.
const VERIFIED = Prisma.sql`(source_id NOT IN ('user', 'ai-agent') AND NOT ('user-corrected' = ANY(quality_flags)))`;

/** One product the agent named, stored per 100 g and shared with every profile. */
export type AiProductInput = {
  unit: "g" | "ml";
  id: string;
  name: string;
  brand?: string | null;
  barcode?: string | null;
  caloriesKcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  fibreG: number;
  /** Named portions in order; the amount is in grams. The first one is portion position 0. */
  portions: Array<{ label: string; amount: number }>;
};
const PRODUCT_COLUMNS = Prisma.sql`id, name, brand, barcode, unit,
  calories_kcal AS "caloriesKcal", protein_g AS "proteinG", fat_g AS "fatG", carbs_g AS "carbsG",
  fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked"`;
/** The columns a search result carries; the same list serves the text search and the Ukrainian-name search. */
const SEARCH_PROJECTION = Prisma.sql`id, name, brand, barcode, unit, (source_id = 'ai-agent') AS "aiAdded",
  calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
  fat_g AS "fatG", carbs_g AS "carbsG", fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked", ${VERIFIED} AS verified,
  category, food_group AS "foodGroup", description, package_quantity AS "packageQuantity", labels, ingredients, nutriscore, nova_group AS "novaGroup", popularity`;

/** A barcode identifies the same product however it is written: UPC-A, EAN-13 with a leading zero, GTIN-14. */
export function gtinKey(barcode: string): string {
  return barcode.replace(/^0+/, '');
}

/** One barcode, one product: raised when a barcode already belongs to a product in the catalog. */
export class FoodCatalogValuesError extends Error {
  constructor() { super('Invalid catalog values'); this.name = 'FoodCatalogValuesError'; }
}

export class FoodBarcodeTakenError extends Error {
  constructor(readonly existing: FoodCatalogProduct) {
    super('barcode already belongs to a catalog product');
    this.name = 'FoodBarcodeTakenError';
  }
}

/** `fibreG` left out (undefined) keeps the product's fibre; a value, or null, sets it and marks it accounted for. */
export type FoodProductCorrection = Pick<FoodCatalogProduct, 'name' | 'brand' | 'caloriesKcal' | 'proteinG' | 'fatG' | 'carbsG'>
  & { fibreG?: number | null };

/** PostgreSQL adapter for `food_catalog_products`; all values remain parameterized. */
export class PrismaFoodCatalogRepository implements FoodCatalogSearchRepository<FoodCatalogProduct> {
  constructor(
    private readonly prisma: Queryable,
    private readonly profileId: number | null = null,
  ) {}

  /** True for the calling profile's own products, so they rank ahead of other users' entries. */
  private ownOrder(): Prisma.Sql {
    return this.profileId === null ? Prisma.sql`FALSE` : Prisma.sql`profile_id = ${this.profileId}`;
  }

  async findByBarcodes(barcodes: string[], limit: number): Promise<FoodCatalogProduct[]> {
    if (barcodes.length === 0) return [];
    return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT id, name, brand, barcode, unit, (source_id = 'ai-agent') AS "aiAdded",
             calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
             fat_g AS "fatG", carbs_g AS "carbsG", fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked", ${VERIFIED} AS verified,
             category, food_group AS "foodGroup", description, package_quantity AS "packageQuantity", labels, ingredients, nutriscore, nova_group AS "novaGroup"
      FROM food_catalog_products
      WHERE barcode IN (${Prisma.join(barcodes)})
      ORDER BY CASE WHEN barcode = ${barcodes[0]} THEN 0 ELSE 1 END,
               CASE WHEN ${this.ownOrder()} THEN 0 WHEN profile_id IS NULL THEN 1 ELSE 2 END,
               popularity DESC, source_id, name
      LIMIT ${limit}
    `);
  }

  /**
   * Spelling correction against the catalog vocabulary (rules in food-catalog-correction.ts). The query returns each
   * typed word's nearest vocabulary words with their counts; the rule picks the correction.
   */
  async correctTokens(tokens: string[]): Promise<string[]> {
    if (tokens.length === 0) return tokens;
    const rows = await this.prisma.$queryRaw<Array<{ ord: number; typed: string; ownFreq: number; candidates: CorrectionCandidate[] }>>(Prisma.sql`
      WITH typed AS (
        SELECT token, ord FROM unnest(ARRAY[${Prisma.join(tokens)}]::text[]) WITH ORDINALITY AS u(token, ord)
      )
      SELECT typed.ord, typed.token AS typed, COALESCE(own.freq, 0) AS "ownFreq",
             COALESCE((
               SELECT json_agg(json_build_object('word', v.word, 'freq', v.freq, 'sim', similarity(v.word, typed.token)))
               FROM (SELECT word, freq FROM food_catalog_word_vocabulary ORDER BY word <-> typed.token LIMIT 60) AS v
             ), '[]'::json) AS candidates
      FROM typed
      LEFT JOIN food_catalog_word_vocabulary AS own ON own.word = typed.token
      ORDER BY typed.ord
    `);
    return rows.map((row) => chooseCorrection(row.typed, Number(row.ownFreq), row.candidates ?? []));
  }

  /**
   * Ukrainian query words to the source words of the glossary. A phrase that is an ok translation as a whole wins
   * (`цільні продукти`); otherwise each Cyrillic word is translated on its own: exact, then its nearest Ukrainian word
   * (typo), then the most frequent word it begins (as the person types). A word with no translation stays as typed, so
   * a Cyrillic product name can still match. Returns the tokens unchanged when nothing translates.
   */
  async translateUaTokens(tokens: string[]): Promise<string[]> {
    if (!tokens.some(hasCyrillic)) return tokens;
    const phrase = tokens.join(' ');
    if (tokens.length > 1) {
      const whole = await this.prisma.$queryRaw<Array<{ word: string }>>(Prisma.sql`
        SELECT word FROM food_word_translation
        WHERE ua = ${phrase} AND status = 'ok'
        ORDER BY freq DESC, word LIMIT 1
      `);
      if (whole[0]) return [whole[0].word];
    }
    const out: string[] = [];
    for (const token of tokens) {
      out.push(hasCyrillic(token) ? await this.translateUaWord(token) : token);
    }
    return out;
  }

  private async translateUaWord(token: string): Promise<string> {
    const exact = await this.translationOf(token);
    if (exact) return exact;
    // Every frequent vocabulary word one letter shorter or longer, or of the same length. The correction rule checks the
    // exact distance itself, so this set is complete and needs no trigram ranking.
    const candidates = await this.prisma.$queryRaw<Array<{ ownFreq: number; candidates: UkrainianCandidate[] }>>(Prisma.sql`
      SELECT COALESCE((SELECT freq FROM food_word_translation_ua_vocab WHERE word = ${token}), 0) AS "ownFreq",
             COALESCE((
               SELECT json_agg(json_build_object('word', v.word, 'freq', v.freq))
               FROM food_word_translation_ua_vocab AS v
               WHERE v.freq >= ${UA_TYPO_RULE.minFreq} AND length(v.word) BETWEEN ${token.length - 1} AND ${token.length + 1}
             ), '[]'::json) AS candidates
    `);
    const corrected = chooseUkrainianCorrection(token, Number(candidates[0]?.ownFreq ?? 0), candidates[0]?.candidates ?? []);
    if (corrected !== token) {
      const viaCorrection = await this.translationOf(corrected);
      if (viaCorrection) return viaCorrection;
    }
    if (token.length >= 3) {
      const begins = await this.prisma.$queryRaw<Array<{ word: string }>>(Prisma.sql`
        SELECT word FROM food_word_translation_ua_vocab
        WHERE word LIKE ${`${token}%`} AND word <> ${token}
        ORDER BY freq DESC, word LIMIT 1
      `);
      if (begins[0]) {
        const viaPrefix = await this.translationOf(begins[0].word);
        if (viaPrefix) return viaPrefix;
      }
    }
    return token;
  }

  private async translationOf(ua: string): Promise<string | null> {
    // The glossary holds translations from several source languages; the English word matches the catalog's English names
    // and the reference products. A word with no English source falls back to the most frequent source word.
    const rows = await this.prisma.$queryRaw<Array<{ word: string }>>(Prisma.sql`
      SELECT word FROM food_word_translation WHERE ua = ${ua} AND status = 'ok' ORDER BY (lang = 'en') DESC, freq DESC, word LIMIT 1
    `);
    return rows[0]?.word ?? null;
  }

  /** Reference products matching English names selected from the Ukrainian name index. */
  async productsByEnglishNames(names: string[]): Promise<FoodCatalogProduct[]> {
    if (names.length === 0) return [];
    return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT ${SEARCH_PROJECTION}
      FROM food_catalog_products
      WHERE source_id IN ('usda-sr-legacy', 'usda-foundation')
        AND duplicate_of IS NULL
        AND name IN (${Prisma.join(names)})
    `);
  }

  /**
   * Products whose normalized name and brand equal the normalized query: the same key and the same visibility as the
   * first tier of `searchText`. User-added products are shared with every profile, so none is filtered out here.
   */
  async productsByExactSearchText(normalizedQuery: string, limit: number): Promise<FoodCatalogProduct[]> {
    return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT ${SEARCH_PROJECTION}
      FROM food_catalog_products
      WHERE search_text = ${normalizedQuery} AND duplicate_of IS NULL
      ORDER BY popularity DESC, name, source_id, id
      LIMIT ${limit}
    `);
  }

  async searchText(input: {
    normalizedQuery: string;
    tokens: string[];
    mode: 'prefix' | 'fuzzy-name' | 'fuzzy';
    limit: number;
  }): Promise<FoodCatalogProduct[]> {
    const projection = SEARCH_PROJECTION;
    if (input.mode === 'prefix') {
      return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
        SELECT id, name, brand, barcode, unit,
               "caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG", "fibreUntracked", verified,
               category, "foodGroup", description, "packageQuantity", labels, ingredients, nutriscore, "novaGroup", "aiAdded"
        FROM (
          (SELECT ${projection}, 0 AS rank
           FROM food_catalog_products
           WHERE search_text = ${input.normalizedQuery} AND duplicate_of IS NULL
           ORDER BY popularity DESC, name, source_id, id
           LIMIT ${input.limit})
          UNION ALL
          (SELECT ${projection}, 1 AS rank
           FROM food_catalog_products
           WHERE search_text LIKE ${`${input.normalizedQuery}%`}
             AND search_text <> ${input.normalizedQuery} AND duplicate_of IS NULL
           ORDER BY popularity DESC, name, source_id, id
           LIMIT ${input.limit})
        ) AS matches
        ORDER BY rank, popularity DESC, name, id
        LIMIT ${input.limit}
      `);
    }
    // Name and brand decide the order: exact, then starts with the query, then similar. Only after that the descriptive
    // words (search_tags) bring in a product that no name or brand matches; they always rank below name matches.
    const q = input.normalizedQuery;
    const tier = Prisma.sql`CASE WHEN search_text = ${q} THEN 0 WHEN search_text LIKE ${`${q}%`} THEN 1 WHEN search_text % ${q} THEN 2 ELSE 3 END`;
    // 'fuzzy-name' matches only names and brands, so a typo query that fills a page never scans the tag index too.
    const nameOnly = input.mode === 'fuzzy-name';
    if (input.tokens.length === 1) {
      return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
        SELECT ${projection}
        FROM food_catalog_products
        WHERE duplicate_of IS NULL AND ${nameOnly ? Prisma.sql`search_text % ${q}` : Prisma.sql`(search_text % ${q} OR search_tags % ${q})`}
        ORDER BY ${tier}, search_text <-> ${q}, popularity DESC, name, source_id, id
        LIMIT ${input.limit}
      `);
    }
    const tokenFilter = input.tokens.length > 1
      ? Prisma.join(input.tokens.map((token) => Prisma.sql`${token} <% search_text`), ' AND ')
      : Prisma.sql`FALSE`;
    const matching = nameOnly
      ? Prisma.sql`(${input.normalizedQuery} <% search_text OR (${tokenFilter}))`
      : Prisma.sql`(${input.normalizedQuery} <% search_text OR (${tokenFilter}) OR ${input.normalizedQuery} <% search_tags)`;
    return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      WITH trigram_threshold AS MATERIALIZED (
        SELECT set_config('pg_trgm.word_similarity_threshold', '0.55', true) AS word_configured,
               set_config('pg_trgm.similarity_threshold', '0.3', true) AS similarity_configured
      )
      SELECT ${projection}
      FROM food_catalog_products
      CROSS JOIN trigram_threshold
      WHERE trigram_threshold.word_configured = '0.55'
        AND trigram_threshold.similarity_configured = '0.3'
        AND duplicate_of IS NULL AND ${matching}
      ORDER BY ${tier}, ${input.normalizedQuery} <<-> search_text, popularity DESC, name, source_id, id
      LIMIT ${input.limit}
    `);
  }

  /** Portions for the given products in sort order; a product without portions is absent from the map. */
  async portionsFor(productIds: string[]): Promise<Map<string, FoodCatalogPortion[]>> {
    const byProduct = new Map<string, FoodCatalogPortion[]>();
    if (productIds.length === 0) return byProduct;
    const rows = await this.prisma.$queryRaw<Array<FoodCatalogPortion & { productId: string }>>(Prisma.sql`
      SELECT product_id AS "productId", sort_order AS "sortOrder", label, amount
      FROM food_catalog_portions
      WHERE product_id IN (${Prisma.join(productIds)})
      ORDER BY product_id, sort_order
    `);
    for (const { productId, ...portion } of rows) {
      const list = byProduct.get(productId) ?? [];
      list.push(portion);
      byProduct.set(productId, list);
    }
    return byProduct;
  }

  async productById(id: string): Promise<FoodCatalogProduct | null> {
    const rows = await this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT ${SEARCH_PROJECTION}
      FROM food_catalog_products
      WHERE id = ${id}
      LIMIT 1
    `);
    const product = rows[0];
    if (!product) return null;
    const portions = (await this.portionsFor([id])).get(id) ?? [];
    return { ...product, portions };
  }

  /**
   * Adds one agent-named product, shared with every profile (profile_id NULL). The id is deterministic, so a retried batch
   * inserts nothing twice: a row with the same id is left exactly as it was.
   */
  async insertAiProduct(input: AiProductInput): Promise<FoodCatalogProduct | null> {
    const searchText = normalizeText(`${input.name} ${input.brand ?? ""}`);
    // RETURNING with ON CONFLICT: an empty result means the row already existed, which is the retry case.
    const inserted = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      INSERT INTO food_catalog_products (
        id, name, brand, barcode, unit, calories_kcal, protein_g, fat_g, carbs_g, fibre_g, fibre_untracked,
        source_id, source_record_id, source_version, source_updated_at,
        countries, source_barcode, quality_flags, search_text, profile_id
      ) VALUES (
        ${input.id}, ${input.name.trim()}, ${input.brand ?? null}, ${input.barcode ?? null}, ${input.unit},
        ${input.caloriesKcal}, ${input.proteinG}, ${input.fatG}, ${input.carbsG}, ${input.fibreG}, FALSE,
        'ai-agent', ${randomUUID()}, 'ai-agent-v1', NOW(),
        ARRAY[]::TEXT[], ${input.barcode ?? null}, ARRAY['ai-added']::TEXT[], ${searchText}, NULL
      )
      ON CONFLICT DO NOTHING
      RETURNING id
    `);
    if (!inserted.length) return this.productById(input.id);
    for (const [index, portion] of input.portions.entries()) {
      await this.prisma.$queryRaw<Array<{ sortOrder: number }>>(Prisma.sql`
        INSERT INTO food_catalog_portions (product_id, sort_order, label, amount)
        VALUES (${input.id}, ${index}, ${portion.label.trim()}, ${portion.amount})
        ON CONFLICT (product_id, sort_order) DO NOTHING
        RETURNING sort_order AS "sortOrder"
      `);
    }
    return this.productById(input.id);
  }

  async createProfileProduct(
    profileId: number,
    input: Omit<FoodCatalogProduct, 'id'>,
    options: { fibreTracked?: boolean } = {},
  ): Promise<FoodCatalogProduct> {
    if (!Number.isSafeInteger(profileId) || profileId <= 0) {
      throw new Error('profileId must be a positive integer');
    }
    if (!input.name.trim() || !UNITS.includes(input.unit)) {
      throw new Error('A product name and supported unit are required');
    }
    const values = [input.caloriesKcal, input.proteinG, input.fatG, input.carbsG, input.fibreG ?? null];
    const limits = [900, 100, 100, 100, 100];
    if (/[\u0000-\u001f\u007f\p{Cf}]/u.test(input.name + (input.brand ?? "")) || values.some((value, i) => value !== null && (!Number.isFinite(value) || value < 0 || ((input.unit === "g" || input.unit === "ml") && value > limits[i]!)))) throw new FoodCatalogValuesError();
    const id = `user:${profileId}:${randomUUID()}`;
    const sourceRecordId = randomUUID();
    const searchText = normalizeText(`${input.name} ${input.brand ?? ''}`);
    // A product entered while fibre tracking is off carries that fact, so its unknown fibre is not read as "no data".
    const fibreG = input.fibreG ?? null;
    const fibreUntracked = options.fibreTracked !== true;
    // The same user-entered product is stored once, whoever enters it.
    const existing = await this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT id, name, brand, barcode, unit,
             calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
             fat_g AS "fatG", carbs_g AS "carbsG", fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked", FALSE AS verified
      FROM food_catalog_products
      WHERE source_id = 'user' AND search_text = ${searchText} AND name = ${input.name.trim()}
        AND brand IS NOT DISTINCT FROM ${input.brand}
        AND barcode IS NOT DISTINCT FROM ${input.barcode} AND unit = ${input.unit}
        AND calories_kcal IS NOT DISTINCT FROM ${input.caloriesKcal}
        AND protein_g IS NOT DISTINCT FROM ${input.proteinG}
        AND fat_g IS NOT DISTINCT FROM ${input.fatG}
        AND carbs_g IS NOT DISTINCT FROM ${input.carbsG}
        AND fibre_g IS NOT DISTINCT FROM ${fibreG}::double precision
        AND fibre_untracked = ${fibreUntracked}
      ORDER BY (profile_id = ${profileId}) DESC, id
      LIMIT 1
    `);
    if (existing[0]) return existing[0];
    if (input.barcode) {
      const taken = await this.productByBarcode(input.barcode);
      if (taken) throw new FoodBarcodeTakenError(taken);
    }
    let rows: FoodCatalogProduct[];
    try {
      rows = await this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      INSERT INTO food_catalog_products (
        id, name, brand, barcode, unit, calories_kcal, protein_g, fat_g, carbs_g, fibre_g, fibre_untracked,
        source_id, source_record_id, source_version, source_updated_at,
        countries, source_barcode, quality_flags, search_text, profile_id
      ) VALUES (
        ${id}, ${input.name.trim()}, ${input.brand}, ${input.barcode}, ${input.unit},
        ${input.caloriesKcal}, ${input.proteinG}, ${input.fatG}, ${input.carbsG}, ${fibreG}::double precision, ${fibreUntracked},
        'user', ${sourceRecordId}, 'user-entry-v1', NOW(),
        ARRAY[]::TEXT[], ${input.barcode}, ARRAY['user-entered']::TEXT[], ${searchText}, ${profileId}
      )
      RETURNING id, name, brand, barcode, unit,
                calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
                fat_g AS "fatG", carbs_g AS "carbsG", fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked", FALSE AS verified
    `);
    } catch (error) {
      // Two people adding the same barcode at once: the unique index lets one in, the other gets the stored product.
      const raced = input.barcode && String((error as { message?: string }).message ?? '').includes('food_catalog_gtin_unique')
        ? await this.productByBarcode(input.barcode)
        : null;
      if (raced) throw new FoodBarcodeTakenError(raced);
      throw error;
    }
    return rows[0];
  }

  /** The product that owns this barcode, whichever way the code is written. */
  async productByBarcode(barcode: string): Promise<FoodCatalogProduct | null> {
    const rows = await this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT ${PRODUCT_COLUMNS}, ${VERIFIED} AS verified
      FROM food_catalog_products
      WHERE barcode IS NOT NULL AND ltrim(barcode, '0') = ${gtinKey(barcode)}
      LIMIT 1
    `);
    return rows[0] ?? null;
  }

  /**
   * A user's correction of a product's name, brand and nutrition. Allowed for any product that has a barcode (a wrong
   * scan result can be fixed by whoever notices) and for a profile's own products. The previous values are kept in
   * food_catalog_corrections, and the product stops counting as verified.
   */
  async correctProduct(
    profileId: number,
    id: string,
    correction: FoodProductCorrection,
  ): Promise<{ status: 'ok'; product: FoodCatalogProduct } | { status: 'not-found' | 'not-allowed' | 'invalid'; product?: undefined }> {
    const searchText = normalizeText(`${correction.name} ${correction.brand ?? ''}`);
    const setsFibre = correction.fibreG !== undefined;
    const fibreG = correction.fibreG ?? null;
    const validValues = [correction.caloriesKcal, correction.proteinG, correction.fatG, correction.carbsG].every(value => typeof value === "number" && Number.isFinite(value) && value >= 0);
    const validPer100 = (correction.caloriesKcal ?? Infinity) <= 900 && (correction.proteinG ?? Infinity) <= 100 && (correction.fatG ?? Infinity) <= 100 && (correction.carbsG ?? Infinity) <= 100 && (fibreG === null || (Number.isFinite(fibreG) && fibreG >= 0 && fibreG <= 100));
    const rows = await this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      WITH old AS (
        SELECT * FROM food_catalog_products WHERE id = ${id} FOR UPDATE
      ), updated AS (
        UPDATE food_catalog_products AS p SET
          name = ${correction.name.trim()}, brand = ${correction.brand},
          calories_kcal = ${correction.caloriesKcal}, protein_g = ${correction.proteinG},
          fat_g = ${correction.fatG}, carbs_g = ${correction.carbsG},
          fibre_g = CASE WHEN ${setsFibre} THEN ${fibreG}::double precision ELSE p.fibre_g END,
          fibre_untracked = CASE WHEN ${setsFibre} THEN FALSE ELSE p.fibre_untracked END,
          search_text = ${searchText},
          quality_flags = CASE WHEN 'user-corrected' = ANY(p.quality_flags) THEN p.quality_flags
                               ELSE array_append(p.quality_flags, 'user-corrected') END,
          updated_at = NOW()
        FROM old
        WHERE p.id = old.id AND (old.barcode IS NOT NULL OR old.profile_id = ${profileId})
          AND old.duplicate_of IS NULL
          AND ${validValues}
          AND (old.unit NOT IN ('g', 'ml') OR ${validPer100})
        RETURNING p.*
      ), audit AS (
        INSERT INTO food_catalog_corrections (product_id, profile_id, previous, changed)
        SELECT old.id, ${profileId},
               jsonb_build_object('name', old.name, 'brand', old.brand, 'caloriesKcal', old.calories_kcal,
                                  'proteinG', old.protein_g, 'fatG', old.fat_g, 'carbsG', old.carbs_g, 'fibreG', old.fibre_g),
               jsonb_build_object('name', updated.name, 'brand', updated.brand, 'caloriesKcal', updated.calories_kcal,
                                  'proteinG', updated.protein_g, 'fatG', updated.fat_g, 'carbsG', updated.carbs_g, 'fibreG', updated.fibre_g)
        FROM old JOIN updated ON updated.id = old.id
        RETURNING 1
      )
      SELECT id, name, brand, barcode, unit, calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
             fat_g AS "fatG", carbs_g AS "carbsG", fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked", FALSE AS verified
      FROM updated
    `);
    if (rows[0]) return { status: 'ok', product: rows[0] };
    const exists = await this.prisma.$queryRaw<Array<{ id: string; barcode: string | null; profileId: number | null }>>(Prisma.sql`SELECT id, barcode, profile_id AS "profileId" FROM food_catalog_products WHERE id = ${id}`);
    if (!exists[0]) return { status: 'not-found' };
    if (exists[0].barcode == null && exists[0].profileId !== profileId) return { status: 'not-allowed' };
    return { status: 'invalid' };
  }
}
