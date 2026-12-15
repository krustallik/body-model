import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";
import { searchFoodCatalog } from "@/modules/food-catalog/food-catalog-search";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const prisma = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
const repository = new PrismaFoodCatalogRepository(prisma, null);
const SOURCE = "word-translation-integration";
const productIds = [`${SOURCE}-1`, `${SOURCE}-2`];

// Fixture: a few glossary rows, with frequencies that make the corrections clear, and a catalog with two products.
const ROWS = [
  { word: "chocolate", lang: "en", ua: "шоколад", status: "ok", freq: 900 },
  { word: "wholefood", lang: "en", ua: "цільні продукти", status: "ok", freq: 120 },
  { word: "yogurt", lang: "en", ua: "йогурт", status: "ok", freq: 500 },
  { word: "cheese", lang: "en", ua: "сир", status: "ok", freq: 300 },
  { word: "fromage", lang: "fr", ua: "", status: "check", freq: 5 },
];

beforeAll(async () => {
  await prisma.$connect();
  await prisma.$executeRaw`DELETE FROM food_catalog_products WHERE source_id = ${SOURCE}`;
  await prisma.$executeRaw`DELETE FROM food_word_translation`;
  await prisma.$executeRaw`DELETE FROM food_word_translation_ua_vocab`;
  for (const row of ROWS) {
    await prisma.$executeRaw`
      INSERT INTO food_word_translation (word, lang, ua, status, freq)
      VALUES (${row.word}, ${row.lang}, ${row.ua}, ${row.status}, ${row.freq})`;
  }
  await prisma.$executeRaw`
    INSERT INTO food_word_translation_ua_vocab (word, freq)
    VALUES ('шоколад', 900), ('цільні', 120), ('продукти', 120), ('йогурт', 500), ('сир', 300)`;
  await prisma.$executeRaw`
    INSERT INTO food_catalog_products (id, name, unit, calories_kcal, protein_g, fat_g, carbs_g, source_id, source_record_id, source_version, source_updated_at, search_text)
    VALUES (${productIds[0]}, 'Dark chocolate bar', 'g', 500, 5, 30, 50, ${SOURCE}, 'a', 'test', NOW(), 'dark chocolate bar'),
           (${productIds[1]}, 'Whole food yogurt', 'g', 60, 4, 2, 6, ${SOURCE}, 'b', 'test', NOW(), 'whole food yogurt')`;
});

afterAll(async () => {
  await prisma.$executeRaw`DELETE FROM food_catalog_products WHERE source_id = ${SOURCE}`;
  await prisma.$executeRaw`DELETE FROM food_word_translation`;
  await prisma.$executeRaw`DELETE FROM food_word_translation_ua_vocab`;
  await prisma.$disconnect();
});

describe("Ukrainian search through the translation glossary", () => {
  it("translates an exact Ukrainian word to its source word", async () => {
    expect(await repository.translateUaTokens(["шоколад"])).toEqual(["chocolate"]);
  });

  it("translates a whole multi-word phrase before the words", async () => {
    expect(await repository.translateUaTokens(["цільні", "продукти"])).toEqual(["wholefood"]);
  });

  it("corrects a typo to the translation of the intended word", async () => {
    expect(await repository.translateUaTokens(["шоклад"])).toEqual(["chocolate"]);
  });

  it("completes a prefix as it is typed", async () => {
    expect(await repository.translateUaTokens(["шокол"])).toEqual(["chocolate"]);
  });

  it("leaves a word without a translation as typed and never changes Latin words", async () => {
    expect(await repository.translateUaTokens(["кардамон"])).toEqual(["кардамон"]);
    expect(await repository.translateUaTokens(["chocolate"])).toEqual(["chocolate"]);
  });

  it("finds the catalog product by a Ukrainian word", async () => {
    const found = await searchFoodCatalog(repository, "шоколад", 20);
    expect(found.map((product) => product.id)).toContain(productIds[0]);
  });

  it("finds it with a typo, and with a two-word phrase", async () => {
    expect((await searchFoodCatalog(repository, "шоклад", 20)).map((p) => p.id)).toContain(productIds[0]);
    expect((await searchFoodCatalog(repository, "цільні продукти", 20)).map((p) => p.id)).toContain(productIds[1]);
  });

  it("falls back to the typed query when the translation finds nothing", async () => {
    await prisma.$executeRaw`UPDATE food_catalog_products SET search_text = 'шоколадний батончик' WHERE id = ${productIds[0]}`;
    try {
      expect((await searchFoodCatalog(repository, "шоколадний", 20)).map((p) => p.id)).toContain(productIds[0]);
    } finally {
      await prisma.$executeRaw`UPDATE food_catalog_products SET search_text = 'dark chocolate bar' WHERE id = ${productIds[0]}`;
    }
  });

  it("with an empty glossary the search is exactly as before", async () => {
    await prisma.$executeRaw`DELETE FROM food_word_translation_ua_vocab`;
    await prisma.$executeRaw`DELETE FROM food_word_translation`;
    expect(await repository.translateUaTokens(["шоколад"])).toEqual(["шоколад"]);
    expect(await searchFoodCatalog(repository, "шоколад", 20)).toEqual([]);
  });
});
