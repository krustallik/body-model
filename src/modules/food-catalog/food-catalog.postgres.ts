import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { FoodCatalogPortion, FoodCatalogProduct } from './food-catalog.types';
import { normalizeText } from './food-catalog-normalization';
import type { FoodCatalogSearchRepository } from './food-catalog-search';

type Queryable = Pick<PrismaClient, '$queryRaw'>;

/** PostgreSQL adapter for `food_catalog_products`; all values remain parameterized. */
export class PrismaFoodCatalogRepository implements FoodCatalogSearchRepository<FoodCatalogProduct> {
  constructor(
    private readonly prisma: Queryable,
    private readonly profileId: number | null = null,
  ) {}

  async findByBarcodes(barcodes: string[], limit: number): Promise<FoodCatalogProduct[]> {
    if (barcodes.length === 0) return [];
    const profileFilter = this.profileId === null
      ? Prisma.sql`profile_id IS NULL`
      : Prisma.sql`(profile_id IS NULL OR profile_id = ${this.profileId})`;
    return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      SELECT id, name, brand, barcode, unit,
             calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
             fat_g AS "fatG", carbs_g AS "carbsG"
      FROM food_catalog_products
      WHERE barcode IN (${Prisma.join(barcodes)}) AND ${profileFilter}
      ORDER BY CASE WHEN barcode = ${barcodes[0]} THEN 0 ELSE 1 END,
               CASE WHEN profile_id IS NOT NULL THEN 0 ELSE 1 END,
               source_id, name
      LIMIT ${limit}
    `);
  }

  async searchText(input: {
    normalizedQuery: string;
    tokens: string[];
    mode: 'prefix' | 'fuzzy';
    limit: number;
  }): Promise<FoodCatalogProduct[]> {
    const profileFilter = this.profileId === null
      ? Prisma.sql`profile_id IS NULL`
      : Prisma.sql`(profile_id IS NULL OR profile_id = ${this.profileId})`;
    const projection = Prisma.sql`id, name, brand, barcode, unit,
      calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
      fat_g AS "fatG", carbs_g AS "carbsG"`;
    if (input.mode === 'prefix') {
      return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
        SELECT id, name, brand, barcode, unit,
               "caloriesKcal", "proteinG", "fatG", "carbsG"
        FROM (
          (SELECT ${projection}, 0 AS rank
           FROM food_catalog_products
           WHERE ${profileFilter} AND search_text = ${input.normalizedQuery}
           LIMIT ${input.limit})
          UNION ALL
          (SELECT ${projection}, 1 AS rank
           FROM food_catalog_products
           WHERE ${profileFilter}
             AND search_text LIKE ${`${input.normalizedQuery}%`}
             AND search_text <> ${input.normalizedQuery}
           LIMIT ${input.limit})
        ) AS matches
        ORDER BY rank
        LIMIT ${input.limit}
      `);
    }
    if (input.tokens.length === 1) {
      return this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
        SELECT ${projection}
        FROM food_catalog_products
        WHERE ${profileFilter} AND search_text % ${input.normalizedQuery}
        ORDER BY search_text <-> ${input.normalizedQuery}, name, source_id
        LIMIT ${input.limit}
      `);
    }
    const tokenFilter = input.tokens.length > 1
      ? Prisma.join(input.tokens.map((token) => Prisma.sql`${token} <% search_text`), ' AND ')
      : Prisma.sql`FALSE`;
    const matching = Prisma.sql`(${input.normalizedQuery} <% search_text OR (${tokenFilter}))`;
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
        AND ${profileFilter} AND ${matching}
      ORDER BY ${input.normalizedQuery} <<-> search_text, name, source_id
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

  async createProfileProduct(
    profileId: number,
    input: Omit<FoodCatalogProduct, 'id'>,
  ): Promise<FoodCatalogProduct> {
    if (!Number.isSafeInteger(profileId) || profileId <= 0) {
      throw new Error('profileId must be a positive integer');
    }
    if (!input.name.trim() || (input.unit !== 'g' && input.unit !== 'ml')) {
      throw new Error('A product name and supported unit are required');
    }
    const id = `user:${profileId}:${randomUUID()}`;
    const sourceRecordId = randomUUID();
    const searchText = normalizeText(`${input.name} ${input.brand ?? ''}`);
    const rows = await this.prisma.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
      INSERT INTO food_catalog_products (
        id, name, brand, barcode, unit, calories_kcal, protein_g, fat_g, carbs_g,
        source_id, source_record_id, source_version, source_updated_at,
        countries, source_barcode, quality_flags, search_text, profile_id
      ) VALUES (
        ${id}, ${input.name.trim()}, ${input.brand}, ${input.barcode}, ${input.unit},
        ${input.caloriesKcal}, ${input.proteinG}, ${input.fatG}, ${input.carbsG},
        'user', ${sourceRecordId}, 'user-entry-v1', NOW(),
        ARRAY[]::TEXT[], ${input.barcode}, ARRAY['user-entered']::TEXT[], ${searchText}, ${profileId}
      )
      RETURNING id, name, brand, barcode, unit,
                calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
                fat_g AS "fatG", carbs_g AS "carbsG"
    `);
    return rows[0];
  }
}
