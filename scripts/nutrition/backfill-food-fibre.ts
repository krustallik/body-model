import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Prisma, PrismaClient } from '@prisma/client';
import { fibreImportRowOf, type FibreImportRow } from '../../src/modules/food-catalog/fibre-import';

/**
 * Fills `food_catalog_products.fibre_g` from freshly normalized source files.
 *
 * - Only source rows (profile_id IS NULL, source_id <> 'user') are touched. Rows created or corrected by users keep
 *   whatever they have, and `fibre_untracked` is never changed here.
 * - Only a stated value is written. A record without fibre in its source writes nothing, so unknown stays NULL; a stated
 *   0 is written as 0.
 * - Default is a dry run that counts what would change. `--apply` writes. Idempotent: rows that already hold the value
 *   are skipped, so a second run changes nothing.
 * - `--emit <file.csv>` only writes the compact `id,fibre_g` list and needs no database (for a server-side psql run).
 * - The database must be on this machine: production is never reached from here.
 */
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const emitIndex = args.indexOf('--emit');
const emitPath = emitIndex >= 0 ? args[emitIndex + 1] : null;
const inputs = args.filter((arg, index) => !arg.startsWith('--') && !(emitIndex >= 0 && index === emitIndex + 1));

if (inputs.length === 0 || (emitIndex >= 0 && !emitPath)) {
  console.error('Usage: npx tsx scripts/nutrition/backfill-food-fibre.ts [--apply] [--emit out.csv] <normalized.jsonl> [more.jsonl ...]');
  process.exit(2);
}

function assertLocalDatabase(): void {
  const url = process.env.DATABASE_URL ?? '';
  let host = '';
  try { host = new URL(url).hostname; } catch { /* handled below */ }
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    throw new Error(`Refusing to run: DATABASE_URL host "${host || 'unreadable'}" is not this machine.`);
  }
}

async function main(): Promise<void> {
  const csv: string[] = ['id,fibre_g'];
  const prisma = emitPath ? null : new PrismaClient();
  if (prisma) assertLocalDatabase();
  const counts = { lines: 0, withFibre: 0, zero: 0, updated: 0, matched: 0 };
  let batch: FibreImportRow[] = [];

  const flush = async (): Promise<void> => {
    if (batch.length === 0 || !prisma) { batch = []; return; }
    const values = Prisma.join(batch.map((row) => Prisma.sql`(${row.id}::text, ${row.fibreG}::double precision)`));
    // Count rows that exist and would change, then write only when asked.
    const [{ matched, changing }] = await prisma.$queryRaw<Array<{ matched: bigint; changing: bigint }>>(Prisma.sql`
      SELECT count(*) AS matched, count(*) FILTER (WHERE p.fibre_g IS DISTINCT FROM v.fibre_g) AS changing
      FROM food_catalog_products p JOIN (VALUES ${values}) AS v(id, fibre_g) ON p.id = v.id
      WHERE p.profile_id IS NULL AND p.source_id <> 'user'
    `);
    counts.matched += Number(matched);
    counts.updated += Number(changing);
    if (apply) {
      await prisma.$executeRaw(Prisma.sql`
        UPDATE food_catalog_products AS p SET fibre_g = v.fibre_g
        FROM (VALUES ${values}) AS v(id, fibre_g)
        WHERE p.id = v.id AND p.profile_id IS NULL AND p.source_id <> 'user' AND p.fibre_g IS DISTINCT FROM v.fibre_g
      `);
    }
    batch = [];
  };

  for (const file of inputs) {
    const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    let lineNumber = 0;
    for await (const line of lines) {
      lineNumber += 1;
      if (!line.trim()) continue;
      counts.lines += 1;
      const row = fibreImportRowOf(line, lineNumber);
      if (!row) continue;
      counts.withFibre += 1;
      if (row.fibreG === 0) counts.zero += 1;
      if (emitPath) csv.push(`${row.id.includes(',') || row.id.includes('"') ? `"${row.id.replaceAll('"', '""')}"` : row.id},${row.fibreG}`);
      else batch.push(row);
      if (batch.length >= 1000) await flush();
    }
  }
  await flush();
  if (emitPath) writeFileSync(emitPath, `${csv.join('\n')}\n`, 'utf8');
  console.log(JSON.stringify({ mode: emitPath ? 'emit' : apply ? 'apply' : 'dry-run', files: inputs.length, ...counts }));
  await prisma?.$disconnect();
}

main().catch((error) => { console.error(error); process.exit(1); });
