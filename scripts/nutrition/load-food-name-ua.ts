import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { parseNameUaFile } from '../../src/modules/food-catalog/food-name-ua';

/**
 * Loads the reviewed Ukrainian names into food_catalog_product_name_ua. A generic USDA product gets a row when its
 * English name matches a translation. Branded and Open Food Facts products are not matched; they keep their own names.
 *
 *   npx tsx scripts/nutrition/load-food-name-ua.ts [--file <jsonl>] [--apply]
 *
 * Without --apply the script validates and prints the counts. With --apply it upserts in one transaction, so a rerun with
 * the same file gives the same rows. It refuses any database that is not on this machine: production loads need their own
 * order and the release runbook.
 */
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const fileArg = args.indexOf('--file');
const file = fileArg >= 0 ? args[fileArg + 1] : join(process.cwd(), 'scripts/nutrition/data/food-name-ua-v1.jsonl');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set.');
  process.exit(2);
}
const host = new URL(databaseUrl).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
  console.error(`Refusing to load into a non-local database (host ${host}).`);
  process.exit(2);
}

const { records, rejected } = parseNameUaFile(readFileSync(file, 'utf8'));
console.log(`translations accepted: ${records.length}`);
console.log(`translations rejected: ${rejected.length}`);
for (const item of rejected.slice(0, 20)) console.log(`  line ${item.line}: ${item.reason}`);

const prisma = new PrismaClient();

async function main() {
  const products = await prisma.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
    SELECT id, name FROM food_catalog_products
    WHERE source_id IN ('usda-sr-legacy', 'usda-foundation')
  `);
  const byName = new Map(records.map((record) => [record.nameEn, record]));
  const matches = products
    .filter((product) => byName.has(product.name))
    .map((product) => {
      const record = byName.get(product.name)!;
      return { id: product.id, nameUk: record.nameUk, source: record.source };
    });
  const matchedNames = new Set(products.map((product) => product.name).filter((name) => byName.has(name)));
  console.log(`generic products scanned: ${products.length}`);
  console.log(`product rows to write: ${matches.length}`);
  console.log(`translations without a product: ${records.length - matchedNames.size}`);

  if (!apply) {
    console.log('dry run: nothing written. Add --apply to write.');
    return;
  }

  const chunkSize = 1000;
  await prisma.$transaction(
    async (tx) => {
      for (let start = 0; start < matches.length; start += chunkSize) {
        const chunk = matches.slice(start, start + chunkSize);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO food_catalog_product_name_ua (product_id, name_ua, source)
          SELECT v.product_id, v.name_ua, v.source
          FROM (VALUES ${Prisma.join(chunk.map((m) => Prisma.sql`(${m.id}, ${m.nameUk}, ${m.source})`))})
            AS v(product_id, name_ua, source)
          ON CONFLICT (product_id) DO UPDATE SET name_ua = EXCLUDED.name_ua, source = EXCLUDED.source
        `);
      }
    },
    { timeout: 300000 },
  );
  const [{ count }] = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT count(*) AS count FROM food_catalog_product_name_ua`);
  console.log(`written. food_catalog_product_name_ua now holds ${count} rows.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
