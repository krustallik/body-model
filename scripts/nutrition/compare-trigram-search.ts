import { performance } from 'node:perf_hooks';
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const runs = Math.max(20, Number(process.argv[2] ?? 30));

type Row = { id: string; name: string; brand: string | null; searchText: string; similarity: number; wordSimilarity: number };

function percentile(samples: number[], value: number): number {
  return samples[Math.min(samples.length - 1, Math.ceil(samples.length * value) - 1)];
}

async function sample(query: string, wordSimilarity: boolean): Promise<Row[]> {
  if (wordSimilarity) {
    return prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT id, name, brand, search_text AS "searchText",
             similarity(search_text, ${query}) AS similarity,
             word_similarity(${query}, search_text) AS "wordSimilarity"
      FROM food_catalog_products
      WHERE ${query} <% search_text
      ORDER BY similarity(search_text, ${query}) DESC, word_similarity(${query}, search_text) DESC, name
      LIMIT 20
    `);
  }
  return prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT id, name, brand, search_text AS "searchText",
           similarity(search_text, ${query}) AS similarity,
           word_similarity(${query}, search_text) AS "wordSimilarity"
    FROM food_catalog_products
    WHERE search_text % ${query} OR search_text LIKE ${`%${query}%`}
    ORDER BY similarity(search_text, ${query}) DESC, name
    LIMIT 20
  `);
}

async function runCase(query: string, matcher: 'similarity+substring' | 'word-similarity') {
  const isWord = matcher === 'word-similarity';
  for (let i = 0; i < 5; i += 1) await sample(query, isWord);
  const timings: number[] = [];
  let rows: Row[] = [];
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    rows = await sample(query, isWord);
    timings.push(performance.now() - start);
  }
  timings.sort((a, b) => a - b);
  return {
    query,
    matcher,
    resultCount: rows.length,
    expectedHitCount: query === 'choclate'
      ? rows.filter((row) => row.searchText.includes('chocolate')).length
      : query === 'kellogg'
        ? rows.filter((row) => (row.brand ?? '').toLowerCase().includes('kellogg')).length
        : undefined,
    p50Ms: Number(percentile(timings, 0.5).toFixed(3)),
    p95Ms: Number(percentile(timings, 0.95).toFixed(3)),
    p99Ms: Number(percentile(timings, 0.99).toFixed(3)),
    top: rows.slice(0, 5).map((row) => ({ name: row.name, brand: row.brand, similarity: Number(row.similarity.toFixed(3)), wordSimilarity: Number(row.wordSimilarity.toFixed(3)) })),
  };
}

async function main() {
  const queries = ['chocolate', 'choclate', 'kellogg', 'whole milk'];
  const results = [];
  for (const query of queries) {
    results.push(await runCase(query, 'similarity+substring'));
    results.push(await runCase(query, 'word-similarity'));
  }
  const [count] = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT count(*)::bigint AS count FROM food_catalog_products`);
  const plan = await prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`
    EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
    SELECT id FROM food_catalog_products WHERE ${'choclate'} <% search_text
    ORDER BY similarity(search_text, ${`choclate`}) DESC, word_similarity(${`choclate`}, search_text) DESC LIMIT 20
  `);
  console.log(JSON.stringify({ database: 'food_catalog_test', rows: Number(count.count), runsPerMatcherQuery: runs, cache: '5 warm-up calls then sequential repeated queries', results, wordSimilarityPlan: plan.map((row) => row['QUERY PLAN']) }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
