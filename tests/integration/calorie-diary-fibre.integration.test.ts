import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";
import { PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const prisma = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
const diary = new CalorieDiaryRepository(prisma);
const DATE = "2043-06-10";
const SOURCE = "fibre-integration";
const key = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const quick = { date: DATE, name: "Fibre fixture", mealSlot: "lunch" as const, caloriesKcal: 400, proteinG: 20, fatG: 10, carbsG: 50 };

let tracking = 0;
let plain = 0;
const productIds: string[] = [];

type Fibre = { fibre_g: number | null; fibre_untracked: boolean; profile_id: number | null };
const fibreOf = async (id: string) =>
  (await prisma.$queryRaw<Fibre[]>`SELECT fibre_g, fibre_untracked, profile_id FROM food_catalog_products WHERE id = ${id}`)[0];

async function sourceProduct(id: string, fibreG: number | null) {
  productIds.push(id);
  await prisma.$executeRaw`
    INSERT INTO food_catalog_products (id, name, unit, calories_kcal, protein_g, fat_g, carbs_g, fibre_g, source_id, source_record_id, source_version, source_updated_at, search_text)
    VALUES (${id}, ${`Fibre source ${id}`}, 'g', 100, 5, 2, 15, ${fibreG}::double precision, ${SOURCE}, ${id}, 'test', NOW(), ${`fibre source ${id}`})`;
}

describe("fibre with PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.$connect();
    tracking = (await prisma.profile.create({ data: { sex: "female", dateOfBirth: new Date("1990-05-01"), fibreTracking: true }, select: { id: true } })).id;
    plain = (await prisma.profile.create({ data: { sex: "male", dateOfBirth: new Date("1990-05-01") }, select: { id: true } })).id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM food_catalog_products WHERE source_id = ${SOURCE} OR profile_id IN (${tracking}, ${plain})`;
    // A diary write marks the model lifecycle stale, and deleting an entry does it again, so entries go first and the
    // lifecycle row (which holds a foreign key to the profile) goes after them.
    await prisma.calorieDiaryEntry.deleteMany({ where: { profileId: { in: [tracking, plain] } } });
    await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: { in: [tracking, plain] } } });
    await prisma.profile.deleteMany({ where: { id: { in: [tracking, plain] } } });
    await prisma.$disconnect();
  });

  it("starts every profile with fibre off, every entry unaccounted and every product unmarked", async () => {
    expect((await prisma.profile.findUniqueOrThrow({ where: { id: plain }, select: { fibreTracking: true } })).fibreTracking).toBe(false);
    const entry = await prisma.calorieDiaryEntry.create({ data: { profileId: plain, date: DATE, name: "Plain", amount: 100, unit: "g", basisAmount: 100, source: "manual" } });
    expect(entry).toMatchObject({ fibreGPer100: null, fibreUntracked: true });
    await sourceProduct("fibre-default", null);
    expect(await fibreOf("fibre-default")).toMatchObject({ fibre_g: null, fibre_untracked: false });
  });

  it("refuses a negative fibre in both tables", async () => {
    await expect(prisma.$executeRaw`UPDATE food_catalog_products SET fibre_g = -1 WHERE id = 'fibre-default'`).rejects.toThrow();
    await expect(prisma.calorieDiaryEntry.create({ data: { profileId: plain, date: DATE, name: "Bad", amount: 1, unit: "g", basisAmount: 100, source: "manual", fibreGPer100: -1 } })).rejects.toThrow();
  });

  it("stores a stated zero, an unknown value and a number as three different things in a quick entry", async () => {
    const zero = await diary.createQuick(tracking, { ...quick, fibreG: 0 }, key(1));
    const unknown = await diary.createQuick(tracking, quick, key(2));
    const some = await diary.createQuick(tracking, { ...quick, fibreG: 7.5 }, key(3));
    expect(zero).toMatchObject({ fibreG: 0, fibreUntracked: false });
    expect(unknown).toMatchObject({ fibreG: null, fibreUntracked: false });
    expect(some).toMatchObject({ fibreG: 7.5, fibreUntracked: false });
    const day = await diary.list(tracking, DATE);
    // One unknown entry makes the day's fibre unknown; it is never the sum of the rest.
    expect(day.totals.fibreG).toBeNull();
    expect(day.entries.map((item) => item.fibreG)).toEqual([0, null, 7.5]);
  });

  it("counts a stated zero in the day's total when every entry states fibre", async () => {
    await diary.createQuick(plain, { ...quick, date: "2043-06-11", fibreG: 3 }, key(4), { aiAssisted: true });
    await diary.createQuick(plain, { ...quick, date: "2043-06-11", fibreG: 0 }, key(5), { aiAssisted: true });
    const day = await diary.list(plain, "2043-06-11");
    expect(day.totals.fibreG).toBe(3);
    expect(day.entries.every((item) => item.fibreUntracked === false && item.aiAssisted)).toBe(true);
  });

  it("drops fibre and marks the entry untracked for a profile that does not track it", async () => {
    const entry = await diary.createQuick(plain, { ...quick, date: "2043-06-12", fibreG: 9 }, key(6));
    expect(entry).toMatchObject({ fibreG: null, fibreUntracked: true });
    const stored = await prisma.calorieDiaryEntry.findFirstOrThrow({ where: { profileId: plain, date: "2043-06-12" } });
    expect(stored).toMatchObject({ fibreGPer100: null, fibreUntracked: true });
  });

  it("snapshots a catalog product's fibre for any profile, and a source's stated zero stays zero", async () => {
    await sourceProduct("fibre-seven", 7);
    await sourceProduct("fibre-zero", 0);
    const base = { date: "2043-06-13", name: "Fibre source", brand: null, barcode: null, amount: 200, unit: "g" as const, basisAmount: 100 as const, mealSlot: "lunch" as const, caloriesKcal: 100, proteinG: 5, fatG: 2, carbsG: 15 };
    const a = await diary.create(tracking, { ...base, catalogProductId: "fibre-seven" }, key(7));
    const b = await diary.create(plain, { ...base, catalogProductId: "fibre-seven", fibreG: 99 }, key(8));
    const zero = await diary.create(plain, { ...base, catalogProductId: "fibre-zero" }, key(9));
    const none = await diary.create(plain, { ...base, catalogProductId: "fibre-default" }, key(10));
    expect(a).toMatchObject({ fibreG: 14, fibreUntracked: false });
    expect(b).toMatchObject({ fibreG: 14, fibreUntracked: false });
    expect(zero).toMatchObject({ fibreG: 0, fibreUntracked: false });
    expect(none).toMatchObject({ fibreG: null, fibreUntracked: false });
  });

  it("marks a product made without fibre tracking, and stores what a tracking profile typed", async () => {
    const entry = { date: "2043-06-14", name: "Home soup", brand: null, barcode: null, amount: 100, unit: "g" as const, basisAmount: 100 as const, mealSlot: "dinner" as const, caloriesKcal: 60, proteinG: 3, fatG: 2, carbsG: 8 };
    const withFibre = await diary.create(tracking, { ...entry, fibreG: 2.2 }, key(11));
    const without = await diary.create(plain, { ...entry, fibreG: 2.2 }, key(12));
    expect(withFibre).toMatchObject({ fibreG: 2.2, fibreUntracked: false });
    expect(without).toMatchObject({ fibreG: null, fibreUntracked: true });
    const products = await prisma.$queryRaw<Array<Fibre & { id: string }>>`SELECT id, fibre_g, fibre_untracked, profile_id FROM food_catalog_products WHERE name = 'Home soup' ORDER BY profile_id`;
    productIds.push(...products.map((product) => product.id));
    expect(products).toEqual([
      expect.objectContaining({ profile_id: tracking, fibre_g: 2.2, fibre_untracked: false }),
      expect.objectContaining({ profile_id: plain, fibre_g: null, fibre_untracked: true }),
    ]);
  });

  it("does not merge a product typed with fibre into the same one typed without it", async () => {
    const catalog = (profileId: number) => new PrismaFoodCatalogRepository(prisma, profileId);
    const product = { name: "Twin bar", brand: null, barcode: null, unit: "g" as const, caloriesKcal: 400, proteinG: 8, fatG: 20, carbsG: 45 };
    const first = await catalog(tracking).createProfileProduct(tracking, { ...product, fibreG: 5 }, { fibreTracked: true });
    const again = await catalog(tracking).createProfileProduct(tracking, { ...product, fibreG: 5 }, { fibreTracked: true });
    const other = await catalog(plain).createProfileProduct(plain, product, { fibreTracked: false });
    productIds.push(first.id, other.id);
    expect(again.id).toBe(first.id);
    expect(other.id).not.toBe(first.id);
    expect(other).toMatchObject({ fibreG: null, fibreUntracked: true });
  });

  it("corrects a product without touching fibre unless a fibre-tracking profile states it", async () => {
    await sourceProduct("fibre-correct", 4.5);
    await prisma.$executeRaw`UPDATE food_catalog_products SET barcode = '4820099990011' WHERE id = 'fibre-correct'`;
    const correction = { name: "Fibre fixed", brand: null, caloriesKcal: 100, proteinG: 5, fatG: 2, carbsG: 15 };
    const untouched = await new PrismaFoodCatalogRepository(prisma, plain).correctProduct(plain, "fibre-correct", correction);
    expect(untouched).toMatchObject({ status: "ok", product: { fibreG: 4.5, fibreUntracked: false } });
    const set = await new PrismaFoodCatalogRepository(prisma, tracking).correctProduct(tracking, "fibre-correct", { ...correction, fibreG: 0 });
    expect(set).toMatchObject({ status: "ok", product: { fibreG: 0, fibreUntracked: false } });
    const cleared = await new PrismaFoodCatalogRepository(prisma, tracking).correctProduct(tracking, "fibre-correct", { ...correction, fibreG: null });
    expect(cleared).toMatchObject({ product: { fibreG: null, fibreUntracked: false } });
  });

  it("edits a quick entry's fibre only while the profile tracks it", async () => {
    const mine = await diary.createQuick(tracking, { ...quick, date: "2043-06-15", fibreG: 1 }, key(13));
    const edited = await diary.update(tracking, Number(mine.id), { fibreG: 6 });
    expect(edited).toMatchObject({ fibreG: 6, fibreUntracked: false });
    const cleared = await diary.update(tracking, Number(mine.id), { fibreG: null });
    expect(cleared).toMatchObject({ fibreG: null, fibreUntracked: false });
    const theirs = await diary.createQuick(plain, { ...quick, date: "2043-06-15" }, key(14));
    const ignored = await diary.update(plain, Number(theirs.id), { fibreG: 6, mealSlot: "snack" });
    expect(ignored).toMatchObject({ fibreG: null, fibreUntracked: true, mealSlot: "snack" });
  });

  it("lets an agent change any entry of its profile, whatever the owner's fibre switch says", async () => {
    await sourceProduct("fibre-agent", 2);
    const entry = await diary.create(plain, { date: "2043-06-16", name: "Fibre source", brand: null, barcode: null, amount: 150, unit: "g", basisAmount: 100, mealSlot: "lunch", catalogProductId: "fibre-agent", caloriesKcal: 100, proteinG: 5, fatG: 2, carbsG: 15 }, key(15));
    // Whole-entry values for 150 g, stored as the entry's own per-100 snapshot, not as a change to the catalog product.
    const changed = await diary.agentUpdate(plain, Number(entry.id), { caloriesKcal: 300, fibreG: 9, name: "Fixed name", mealSlot: "dinner", date: "2043-06-17" });
    expect(changed).toMatchObject({ date: "2043-06-17", name: "Fixed name", mealSlot: "dinner", caloriesKcal: 300, fibreG: 9, fibreUntracked: false });
    expect(changed?.per100).toMatchObject({ caloriesKcal: 200, fibreG: 6 });
    expect(await fibreOf("fibre-agent")).toMatchObject({ fibre_g: 2 });
    // A new amount keeps the per-100 snapshot, and values sent with it are for the new amount.
    const resized = await diary.agentUpdate(plain, Number(entry.id), { amount: 300, caloriesKcal: 300 });
    expect(resized).toMatchObject({ amount: 300, caloriesKcal: 300 });
    expect(resized?.per100.caloriesKcal).toBe(100);
    expect(resized?.fibreG).toBe(18);
    // A stated zero is a zero.
    expect((await diary.agentUpdate(plain, Number(entry.id), { fibreG: 0 }))?.fibreG).toBe(0);
  });

  it("keeps a quick entry's amount fixed for an agent, and never reaches another profile's entry", async () => {
    const quickEntry = await diary.createQuick(plain, { ...quick, date: "2043-06-18" }, key(16));
    await expect(diary.agentUpdate(plain, Number(quickEntry.id), { amount: 5 })).rejects.toMatchObject({ name: "DiaryQuickEntryAmountError" });
    expect(await diary.agentUpdate(plain, Number(quickEntry.id), { caloriesKcal: 123, fibreG: 4 })).toMatchObject({ caloriesKcal: 123, fibreG: 4, fibreUntracked: false });
    expect(await diary.agentUpdate(tracking, Number(quickEntry.id), { caloriesKcal: 1 })).toBeNull();
    expect(await diary.entryById(tracking, Number(quickEntry.id))).toBeNull();
    expect((await diary.entryById(plain, Number(quickEntry.id)))?.caloriesKcal).toBe(123);
    expect(await diary.delete(tracking, Number(quickEntry.id))).toBe(false);
    expect(await diary.delete(plain, Number(quickEntry.id))).toBe(true);
    expect(await diary.entryById(plain, Number(quickEntry.id))).toBeNull();
    expect(await diary.delete(plain, Number(quickEntry.id))).toBe(false);
  });

  it("keeps the fibre when the profile switches tracking off and on again", async () => {
    await prisma.profile.update({ where: { id: tracking }, data: { fibreTracking: false } });
    const hidden = await diary.list(tracking, DATE);
    expect(hidden.entries.some((item) => item.fibreG === 7.5)).toBe(true);
    await prisma.profile.update({ where: { id: tracking }, data: { fibreTracking: true } });
    expect((await diary.list(tracking, DATE)).entries.some((item) => item.fibreG === 7.5)).toBe(true);
  });
});
