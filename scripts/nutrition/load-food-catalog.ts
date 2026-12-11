import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { Prisma, PrismaClient } from '@prisma/client';
import type { FoodCatalogImportRecord } from '../../src/modules/food-catalog/food-catalog.types';

const prisma = new PrismaClient();
// --portions-only rewrites portions for products that are already loaded; products are not touched.
const portionsOnly = process.argv.includes('--portions-only');
const inputs = process.argv.slice(2).filter((arg) => arg !== '--portions-only');
const batchSize = 400;

if (inputs.length === 0) {
  console.error('Usage: npx tsx scripts/nutrition/load-food-catalog.ts <normalized.jsonl> [more.jsonl ...]');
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
  return record;
}

async function writeBatch(batch: Array<FoodCatalogImportRecord & { searchText: string }>): Promise<void> {
  if (batch.length === 0) return;
  const textArray = (items: string[]) => items.length
    ? Prisma.sql`ARRAY[${Prisma.join(items.map((item) => Prisma.sql`${item}`))}]::TEXT[]`
    : Prisma.sql`ARRAY[]::TEXT[]`;
  const values = Prisma.join(batch.map((row) => Prisma.sql`(
    ${row.id}, ${row.name}, ${row.brand}, ${row.barcode}, ${row.unit},
    ${row.caloriesKcal}, ${row.proteinG}, ${row.fatG}, ${row.carbsG},
    ${row.sourceId}, ${row.sourceRecordId}, ${row.sourceVersion}, ${new Date(row.sourceUpdatedAt).toISOString()}::timestamptz,
    ${textArray(row.countries)}, ${textArray(row.sourceCountryTags)}, ${row.sourceBarcode}, ${textArray(row.qualityFlags)}, ${row.searchText}, NULL
  )`));
  if (!portionsOnly) await prisma.$executeRaw(Prisma.sql`
    INSERT INTO food_catalog_products (
      id, name, brand, barcode, unit, calories_kcal, protein_g, fat_g, carbs_g,
      source_id, source_record_id, source_version, source_updated_at,
      countries, source_country_tags, source_barcode, quality_flags, search_text, profile_id
    ) VALUES ${values}
    ON CONFLICT (source_id, source_record_id) DO UPDATE SET
      name = EXCLUDED.name, brand = EXCLUDED.brand, barcode = EXCLUDED.barcode,
      unit = EXCLUDED.unit, calories_kcal = EXCLUDED.calories_kcal,
      protein_g = EXCLUDED.protein_g, fat_g = EXCLUDED.fat_g, carbs_g = EXCLUDED.carbs_g,
      source_version = EXCLUDED.source_version, source_updated_at = EXCLUDED.source_updated_at,
      countries = EXCLUDED.countries, source_country_tags = EXCLUDED.source_country_tags,
      source_barcode = EXCLUDED.source_barcode,
      quality_flags = EXCLUDED.quality_flags, search_text = EXCLUDED.search_text,
      updated_at = NOW()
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

async function main(): Promise<void> {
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
    console.log(JSON.stringify({ files: inputs, lines, loaded, idempotentKey: 'source_id + source_record_id' }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
