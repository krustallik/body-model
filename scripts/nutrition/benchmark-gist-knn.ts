import { performance } from 'node:perf_hooks';
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const runs = Math.max(20, Number(process.argv[2] ?? 30));
type Row = { name: string; brand: string | null; searchText: string; distance: number };

function percentile(samples: number[], value: number): number {
  return samples[Math.min(samples.length - 1, Math.ceil(samples.length * value) - 1)];
}

async function sample(query: string, word: boolean): Promise<Row[]> {
  return word
    ? prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT name, brand, search_text AS "searchText", ${query} <<-> search_text AS distance
        FROM food_catalog_products
        WHERE ${query} <% search_text
        ORDER BY ${query} <<-> search_text
        LIMIT 20
      `)
    : prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT name, brand, search_text AS "searchText", search_text <-> ${query} AS distance
        FROM food_catalog_products
        WHERE search_text % ${query}
        ORDER BY search_text <-> ${query}
        LIMIT 20
      `);
}

async function main(): Promise<void> {
  const results = [];
  for (const query of ['chocolate', 'choclate', 'kellogg', 'whole milk']) {
    for (const [matcher, word] of [['similarity-distance', false], ['word-distance', true]] as const) {
      for (let i = 0; i < 5; i += 1) await sample(query, word);
      const timings: number[] = [];
      let rows: Row[] = [];
      for (let i = 0; i < runs; i += 1) {
        const start = performance.now();
        rows = await sample(query, word);
        timings.push(performance.now() - start);
      }
      timings.sort((a, b) => a - b);
      results.push({
        query,
        matcher,
        p50Ms: Number(percentile(timings, 0.5).toFixed(3)),
        p95Ms: Number(percentile(timings, 0.95).toFixed(3)),
        p99Ms: Number(percentile(timings, 0.99).toFixed(3)),
        expectedChocolateCorrectionHits: query === 'choclate'
          ? rows.filter((row) => row.searchText.includes('chocolate')).length
          : undefined,
        top: rows.slice(0, 5).map((row) => ({ name: row.name, brand: row.brand, distance: Number(row.distance.toFixed(3)) })),
      });
    }
  }
  const plan = await prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`
    EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
    SELECT id FROM food_catalog_products
    WHERE ${'choclate'} <% search_text
    ORDER BY ${'choclate'} <<-> search_text LIMIT 20
  `);
  const [sizes] = await prisma.$queryRaw<Array<{ total: string; indexes: string }>>(Prisma.sql`
    SELECT pg_size_pretty(pg_total_relation_size('food_catalog_products')) AS total,
           pg_size_pretty(pg_indexes_size('food_catalog_products')) AS indexes
  `);
  console.log(JSON.stringify({ database: 'food_catalog_test', rows: 439507, runsPerCase: runs, cache: '5 warm-up calls then sequential repeated queries', tableAndIndexes: sizes, results, wordDistancePlan: plan.map((row) => row['QUERY PLAN']) }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
