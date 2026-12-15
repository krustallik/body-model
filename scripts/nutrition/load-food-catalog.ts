import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { Prisma, PrismaClient } from '@prisma/client';
import type { FoodCatalogImportRecord } from '../../src/modules/food-catalog/food-catalog.types';
import { normalizeText } from '../../src/modules/food-catalog/food-catalog-normalization';

const prisma = new PrismaClient();
// --portions-only rewrites portions for products that are already loaded; products are not touched.
const portionsOnly = process.argv.includes('--portions-only');
// --descriptors-only fills the descriptive columns of products that are already loaded; nothing else is touched.
const descriptorsOnly = process.argv.includes('--descriptors-only');
// --mark-duplicates-only only refreshes which products are hidden from text search as duplicates; no input files.
const markOnly = process.argv.includes('--mark-duplicates-only');
const inputs = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const batchSize = descriptorsOnly ? 1000 : 400;

if (inputs.length === 0 && !markOnly) {
  console.error('Usage: npx tsx scripts/nutrition/load-food-catalog.ts [--portions-only | --descriptors-only] <normalized.jsonl> [more.jsonl ...]\n       npx tsx scripts/nutrition/load-food-catalog.ts --mark-duplicates-only');
  process.exit(2);
}

function parseRecord(line: string, lineNumber: number): FoodCatalogImportRecord & { searchText: string } {
  const record = JSON.parse(line) as FoodCatalogImportRecord & { searchText: string };
  if (!record.id || !record.sourceId || !record.sourceRecordId || !record.sourceVersion) {
    throw new Error(`Line ${lineNumber}: missing stable ID or source provenance`);
  }
  if (!record.name?.trim() || (record.unit !== 'g' && record.unit !== 'ml')) {
    throw new Error(`Line ${lineNumber}: missing name or invalid unit`);
  }
  for (const key of ['caloriesKcal', 'proteinG', 'fatG', 'carbsG'] as const) {
    const value = record[key];
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new Error(`Line ${lineNumber}: invalid ${key}`);
    }
  }
  // Fibre is optional: a file written before fibre existed has no fibreG, and that stays unknown (not zero).
  if (record.fibreG !== undefined && record.fibreG !== null && (!Number.isFinite(record.fibreG) || record.fibreG < 0)) {
    throw new Error(`Line ${lineNumber}: invalid fibreG`);
  }
  return record;
}

async function writeDescriptors(batch: Array<FoodCatalogImportRecord & { searchText: string }>): Promise<void> {
  const labels = (items: string[]) => items.length
    ? Prisma.sql`ARRAY[${Prisma.join(items.map((item) => Prisma.sql`${item}`))}]::TEXT[]`
    : Prisma.sql`ARRAY[]::TEXT[]`;
  const values = Prisma.join(batch.map((row) => Prisma.sql`(
    ${row.id}::text, ${row.category ?? null}::text, ${row.foodGroup ?? null}::text, ${row.description ?? null}::text,
    ${row.packageQuantity ?? null}::text, ${labels(row.labels ?? [])}, ${row.ingredients ?? null}::text,
    ${row.nutriscore ?? null}::char(1), ${row.novaGroup ?? null}::smallint, ${row.popularity ?? 0}::integer, ${tagsOf(row)}::text
  )`));
  await prisma.$executeRaw(Prisma.sql`
    UPDATE food_catalog_products AS p SET
      category = v.category, food_group = v.food_group, description = v.description, search_tags = v.search_tags,
      package_quantity = v.package_quantity, labels = v.labels, ingredients = v.ingredients,
      nutriscore = v.nutriscore, nova_group = v.nova_group, popularity = v.popularity
    FROM (VALUES ${values}) AS v(id, category, food_group, description, package_quantity, labels, ingredients, nutriscore, nova_group, popularity, search_tags)
    WHERE p.id = v.id
  `);
}

type ImportRow = FoodCatalogImportRecord & { searchText: string };

// Descriptive words that find a product when no name or brand matches (see search_tags in the migrations).
const tagsOf = (row: FoodCatalogImportRecord) => normalizeText([row.category, row.foodGroup, row.description, ...(row.labels ?? [])]
  .filter((part): part is string => Boolean(part)).join(' ')) || null;

// One barcode, one product: a record whose barcode already belongs to another catalog product (or to an earlier
// record of this batch) is the same product seen twice, so it is not loaded again. Leading zeros do not make a new code.
async function withoutBarcodeDuplicates(batch: ImportRow[]): Promise<ImportRow[]> {
  const keyOf = (barcode: string | null | undefined) => (barcode ? barcode.replace(/^0+/, '') : '');
  const keys = [...new Set(batch.map((row) => keyOf(row.barcode)).filter(Boolean))];
  if (keys.length === 0) return batch;
  const owners = await prisma.$queryRaw<Array<{ key: string; id: string }>>(Prisma.sql`
    SELECT ltrim(barcode, '0') AS key, id FROM food_catalog_products
    WHERE barcode IS NOT NULL AND ltrim(barcode, '0') IN (${Prisma.join(keys)})
  `);
  const ownerOf = new Map(owners.map((owner) => [owner.key, owner.id]));
  const claimed = new Set<string>();
  return batch.filter((row) => {
    const key = keyOf(row.barcode);
    if (!key) return true;
    const owner = ownerOf.get(key);
    if ((owner && owner !== row.id) || claimed.has(key)) return false;
    claimed.add(key);
    return true;
  });
}

async function writeBatch(incoming: ImportRow[]): Promise<void> {
  if (incoming.length === 0) return;
  if (descriptorsOnly) {
    await writeDescriptors(incoming);
    return;
  }
  // A barcode of only zeros identifies nothing; the product is loaded without one.
  for (const row of incoming) if (row.barcode && /^0+$/.test(row.barcode)) row.barcode = null;
  const batch = await withoutBarcodeDuplicates(incoming);
  if (batch.length === 0) return;
  const textArray = (items: string[]) => items.length
    ? Prisma.sql`ARRAY[${Prisma.join(items.map((item) => Prisma.sql`${item}`))}]::TEXT[]`
    : Prisma.sql`ARRAY[]::TEXT[]`;
  const values = Prisma.join(batch.map((row) => Prisma.sql`(
    ${row.id}, ${row.name}, ${row.brand}, ${row.barcode}, ${row.unit},
    ${row.caloriesKcal}, ${row.proteinG}, ${row.fatG}, ${row.carbsG}, ${row.fibreG ?? null}::double precision,
    ${row.sourceId}, ${row.sourceRecordId}, ${row.sourceVersion}, ${new Date(row.sourceUpdatedAt).toISOString()}::timestamptz,
    ${textArray(row.countries)}, ${textArray(row.sourceCountryTags)}, ${row.sourceBarcode}, ${textArray(row.qualityFlags)}, ${row.searchText}, NULL,
    ${row.category ?? null}, ${row.foodGroup ?? null}, ${row.description ?? null}, ${row.packageQuantity ?? null},
    ${textArray(row.labels ?? [])}, ${row.ingredients ?? null}, ${row.nutriscore ?? null}, ${row.novaGroup ?? null}, ${row.popularity ?? 0}, ${tagsOf(row)}
  )`));
  if (!portionsOnly) await prisma.$executeRaw(Prisma.sql`
    INSERT INTO food_catalog_products (
      id, name, brand, barcode, unit, calories_kcal, protein_g, fat_g, carbs_g, fibre_g,
      source_id, source_record_id, source_version, source_updated_at,
      countries, source_country_tags, source_barcode, quality_flags, search_text, profile_id,
      category, food_group, description, package_quantity, labels, ingredients, nutriscore, nova_group, popularity, search_tags
    ) VALUES ${values}
    ON CONFLICT (source_id, source_record_id) DO UPDATE SET
      name = EXCLUDED.name, brand = EXCLUDED.brand, barcode = EXCLUDED.barcode,
      unit = EXCLUDED.unit, calories_kcal = EXCLUDED.calories_kcal,
      protein_g = EXCLUDED.protein_g, fat_g = EXCLUDED.fat_g, carbs_g = EXCLUDED.carbs_g,
      -- A file without fibre must not erase a value an earlier file or the backfill already gave the product.
      fibre_g = COALESCE(EXCLUDED.fibre_g, food_catalog_products.fibre_g),
      source_version = EXCLUDED.source_version, source_updated_at = EXCLUDED.source_updated_at,
      countries = EXCLUDED.countries, source_country_tags = EXCLUDED.source_country_tags,
      source_barcode = EXCLUDED.source_barcode,
      quality_flags = EXCLUDED.quality_flags, search_text = EXCLUDED.search_text,
      category = EXCLUDED.category, food_group = EXCLUDED.food_group, description = EXCLUDED.description,
      package_quantity = EXCLUDED.package_quantity, labels = EXCLUDED.labels, ingredients = EXCLUDED.ingredients,
      nutriscore = EXCLUDED.nutriscore, nova_group = EXCLUDED.nova_group, popularity = EXCLUDED.popularity,
      search_tags = EXCLUDED.search_tags, updated_at = NOW()
    -- A product a user has corrected keeps the correction when the source file is imported again.
    WHERE NOT ('user-corrected' = ANY(food_catalog_products.quality_flags))
  `);
  await writePortions(batch);
}

// Portions are replaced per product, so a product's list always matches its latest normalized record.
async function writePortions(batch: Array<FoodCatalogImportRecord & { searchText: string }>): Promise<void> {
  const rows = batch.flatMap((row) => (row.portions ?? []).map((portion, index) =>
    Prisma.sql`(${row.id}, ${index}, ${portion.label}, ${portion.amount})`));
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`DELETE FROM food_catalog_portions WHERE product_id IN (${Prisma.join(batch.map((row) => row.id))})`);
    if (rows.length > 0) {
      await tx.$executeRaw(Prisma.sql`INSERT INTO food_catalog_portions (product_id, sort_order, label, amount) VALUES ${Prisma.join(rows)}`);
    }
  });
}

// The same reference food under several barcodes (same name, brand, unit and nutrition to the whole number) is kept for
// barcode lookup but only one representative is searchable: a user's correction first, then the richest record, the most
// scanned, one with a barcode. Products users added are never hidden.
async function markDuplicates(): Promise<number> {
  await prisma.$executeRaw(Prisma.sql`
    WITH ranked AS (
      SELECT id,
             first_value(id) OVER w AS keep,
             row_number() OVER w AS rn
      FROM food_catalog_products
      WHERE profile_id IS NULL AND source_id <> 'user'
      WINDOW w AS (
        PARTITION BY search_text, unit, round(calories_kcal), round(protein_g), round(fat_g), round(carbs_g)
        ORDER BY ('user-corrected' = ANY(quality_flags)) DESC,
                 ((category IS NOT NULL)::int + (description IS NOT NULL)::int + (ingredients IS NOT NULL)::int
                  + (package_quantity IS NOT NULL)::int + (nova_group IS NOT NULL)::int) DESC,
                 popularity DESC, (barcode IS NOT NULL) DESC, id
      )
    )
    UPDATE food_catalog_products AS p
    SET duplicate_of = CASE WHEN ranked.rn = 1 THEN NULL ELSE ranked.keep END
    FROM ranked
    WHERE p.id = ranked.id AND p.duplicate_of IS DISTINCT FROM (CASE WHEN ranked.rn = 1 THEN NULL ELSE ranked.keep END)
  `);
  const hidden = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT count(*) AS count FROM food_catalog_products WHERE duplicate_of IS NOT NULL`);
  return Number(hidden[0]?.count ?? 0);
}

// Rebuilds the spelling-correction vocabulary from the visible catalog names (see the word_vocabulary migration).
async function rebuildVocabulary(): Promise<number> {
  await prisma.$transaction([
    prisma.$executeRaw(Prisma.sql`TRUNCATE food_catalog_word_vocabulary`),
    prisma.$executeRaw(Prisma.sql`
      INSERT INTO food_catalog_word_vocabulary (word, freq)
      SELECT word, count(*)::integer
      FROM food_catalog_products, regexp_split_to_table(search_text, '[^[:alnum:]]+') AS word
      WHERE duplicate_of IS NULL AND length(word) >= 3
      GROUP BY word
    `),
  ]);
  const count = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT count(*) AS count FROM food_catalog_word_vocabulary`);
  return Number(count[0]?.count ?? 0);
}

async function main(): Promise<void> {
  if (markOnly) {
    try {
      const hiddenDuplicates = await markDuplicates();
      console.log(JSON.stringify({ hiddenDuplicates, vocabulary: await rebuildVocabulary() }));
    } finally {
      await prisma.$disconnect();
    }
    return;
  }
  let batch: Array<FoodCatalogImportRecord & { searchText: string }> = [];
  let lines = 0;
  let loaded = 0;
  try {
    for (const input of inputs) {
      const reader = createInterface({ input: createReadStream(input, { encoding: 'utf8' }), crlfDelay: Infinity });
      for await (const line of reader) {
        lines += 1;
        if (!line.trim()) continue;
        batch.push(parseRecord(line, lines));
        if (batch.length >= batchSize) {
          await writeBatch(batch);
          loaded += batch.length;
          batch = [];
        }
      }
    }
    await writeBatch(batch);
    loaded += batch.length;
    const hiddenDuplicates = portionsOnly || descriptorsOnly ? undefined : await markDuplicates();
    const vocabulary = portionsOnly || descriptorsOnly ? undefined : await rebuildVocabulary();
    console.log(JSON.stringify({ files: inputs, lines, loaded, hiddenDuplicates, vocabulary, idempotentKey: 'source_id + source_record_id' }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
