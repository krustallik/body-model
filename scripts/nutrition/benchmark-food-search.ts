import { performance } from 'node:perf_hooks';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaFoodCatalogRepository } from '../../src/modules/food-catalog/food-catalog.postgres';
import { searchFoodCatalog } from '../../src/modules/food-catalog/food-catalog-search';
import type { FoodCatalogProduct } from '../../src/modules/food-catalog/food-catalog.types';

const prisma = new PrismaClient();
const runs = Math.max(20, Number(process.argv[2] ?? 100));

function percentile(samples: number[], value: number): number {
  return samples[Math.min(samples.length - 1, Math.ceil(samples.length * value) - 1)];
}

async function main(): Promise<void> {
  const [counts] = await prisma.$queryRaw<Array<{ count: bigint; bytes: bigint }>>(Prisma.sql`
    SELECT count(*)::bigint AS count,
           pg_total_relation_size('food_catalog_products')::bigint AS bytes
    FROM food_catalog_products
  `);
  const [barcode] = await prisma.$queryRaw<Array<{ barcode: string }>>(Prisma.sql`
    SELECT barcode FROM food_catalog_products WHERE barcode IS NOT NULL ORDER BY id LIMIT 1
  `);
  const repo = new PrismaFoodCatalogRepository(prisma);
  const cases: Array<{ label: string; query: string }> = [
    { label: 'short-prefix-2', query: 'ch' },
    { label: 'short-prefix-3', query: 'cho' },
    { label: 'fuzzy-one-token', query: 'chocolate' },
    { label: 'fuzzy-two-token-any-order', query: 'whole milk' },
    ...(barcode ? [{ label: 'exact-barcode', query: barcode.barcode }] : []),
  ];
  const results: Array<Record<string, unknown>> = [];
  for (const testCase of cases) {
    for (let warmup = 0; warmup < 10; warmup += 1) {
      await searchFoodCatalog<FoodCatalogProduct>(repo, testCase.query, 20);
    }
    const samples: number[] = [];
    let resultCount = 0;
    for (let run = 0; run < runs; run += 1) {
      const start = performance.now();
      const rows = await searchFoodCatalog<FoodCatalogProduct>(repo, testCase.query, 20);
      samples.push(performance.now() - start);
      resultCount = rows.length;
    }
    samples.sort((left, right) => left - right);
    results.push({
      label: testCase.label,
      query: testCase.label === 'exact-barcode' ? '<valid sample GTIN>' : testCase.query,
      resultCount,
      runs,
      p50Ms: Number(percentile(samples, 0.50).toFixed(3)),
      p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
      p99Ms: Number(percentile(samples, 0.99).toFixed(3)),
      sequentialQps: Number((1000 / (samples.reduce((sum, item) => sum + item, 0) / samples.length)).toFixed(1)),
    });
  }
  const plan = await prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
    'EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT id FROM food_catalog_products WHERE profile_id IS NULL AND search_text % $1 ORDER BY search_text <-> $1 LIMIT 20',
    'chocolate',
  );
  console.log(JSON.stringify({
    environment: { database: 'food_catalog_test', rows: Number(counts.count), tableAndIndexBytes: Number(counts.bytes), runsPerCase: runs, cache: '10 warm-up calls; then sequential repeated queries' },
    cases: results,
    oneTokenPlan: plan.map((row) => row['QUERY PLAN']),
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
