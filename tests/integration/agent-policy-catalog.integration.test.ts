import { consentHeaders } from "../helpers/agent-consent";
import { PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";
import { GET as readPolicy, POST as acceptPolicy } from "@/app/api/v1/agent/policy/route";
import { POST as searchProducts } from "@/app/api/v1/agent/food-catalog/search/route";
import { GET as readProduct, PATCH as correctProduct } from "@/app/api/v1/agent/food-catalog/products/[id]/route";
import { POST as batch } from "@/app/api/v1/agent/calorie-diary/batch/route";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";
import { createCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { acceptAgentPolicy, hasAcceptedAgentPolicy } from "@/modules/calorie-diary/agent-policy.repository";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";
import { attachAgentProductBarcode, getAgentProduct, patchAgentProduct } from "@/modules/food-catalog/agent-product.repository";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";

const db = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
const productId = "qa-agent:" + randomUUID();
let profileId = 0;
const userId = randomUUID();
describe("agent catalog and policy on PostgreSQL", () => {
  beforeAll(async () => {
    await db.user.create({ data: { id: userId, name: "Synthetic agent QA", email: userId + "@example.invalid", emailVerified: true } });
    profileId = (await db.profile.create({ data: { userId, sex: "male", dateOfBirth: new Date("1990-05-01") } })).id;
  });
  afterAll(async () => {
    if (profileId) {
      await db.calorieDiaryEntry.deleteMany({ where: { profileId } });
      await db.physiologyV7Lifecycle.deleteMany({ where: { profileId } });
      await db.calorieAgentKey.deleteMany({ where: { profileId } });
      await db.calorieDiaryOperation.deleteMany({ where: { profileId } });
      await db.$executeRaw`DELETE FROM food_catalog_products WHERE id = ${productId}`;
      await db.profile.deleteMany({ where: { id: profileId } });
      await db.user.deleteMany({ where: { id: userId } });
    }
    await db.$disconnect();
  });
  it("accepts only the current policy for an active key", async () => {
    const key = await createCalorieAgentKey(profileId, "QA");
    expect(await hasAcceptedAgentPolicy(key.id)).toBe(false);
    expect(await acceptAgentPolicy(key.id, "old")).toBe(false);
    expect(await acceptAgentPolicy(key.id, AGENT_POLICY_VERSION)).toBe(true);
    expect(await hasAcceptedAgentPolicy(key.id)).toBe(true);
    await db.calorieAgentKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
    expect(await hasAcceptedAgentPolicy(key.id)).toBe(false);
    expect(await acceptAgentPolicy(key.id, AGENT_POLICY_VERSION)).toBe(false);
  });
  it("audits corrections, rejects a stale concurrent update and preserves diary snapshots", async () => {
    const product = await foodCatalogService.createAiProduct({
      id: productId, name: "Яйце", unit: "g", caloriesKcal: 140, proteinG: 12, fatG: 10, carbsG: 0.5, fibreG: 0,
      portions: [{ label: "Мале", amount: 40 }],
    });
    expect(product?.id).toBe(productId);
    const before = await getAgentProduct(productId);
    if (!before) throw Error("Missing test product");
    const entry = await calorieDiaryService.create(profileId, {
      date: "2043-06-15", name: "Яйце", brand: null, barcode: null, unit: "g", basisAmount: 100,
      catalogProductId: productId, mealSlot: "lunch", caloriesKcal: 140, proteinG: 12, fatG: 10, carbsG: 0.5,
      portion: { position: 0, count: 1 },
    }, randomUUID(), { aiAssisted: true });
    const results = await Promise.all([
      patchAgentProduct(profileId, productId, { expectedVersion: before.version, portions: [{ label: "Велике", amount: 60 }] }),
      patchAgentProduct(profileId, productId, { expectedVersion: before.version, portions: [{ label: "Середнє", amount: 50 }] }),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const audit = await db.food_catalog_corrections.findMany({ where: { product_id: productId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ profile_id: profileId, changed: { _actor: "agent", _policyVersion: AGENT_POLICY_VERSION }, previous: { portions: [{ label: "Мале", amount: 40, sortOrder: 0 }] } });
    const stored = await db.calorieDiaryEntry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(stored).toMatchObject({ name: "Яйце", caloriesKcalPer100: 140, portionAmount: 40, catalogProductId: productId });
    expect((await calorieDiaryService.portionsForEntry(profileId, entry.id))?.length).toBe(2);
  });  it("requires policy acceptance and supports an idempotent multi-day batch", async () => {
    const key = await createCalorieAgentKey(profileId, "HTTP QA");
    const headers = { ...consentHeaders, authorization: "Bearer " + key.token, "content-type": "application/json" };
    const req = (path: string, method: string, body?: unknown, extra: Record<string, string> = {}) =>
      new Request("http://127.0.0.1" + path, { method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const ctx = { params: Promise.resolve({ id: productId }) };
    expect((await readProduct(req("/product", "GET"), ctx)).status).toBe(403);
    const policy = await (await readPolicy(req("/policy", "GET"))).json();
    expect(policy.version).toBe(AGENT_POLICY_VERSION);
    expect((await acceptPolicy(req("/policy", "POST", { version: policy.version, challenge: policy.challenge }, { "BodyCast-Policy-Read-And-Accepted-See-GET-Api-V1-Agent-Policy": "" }))).status).toBe(403);
    expect((await acceptPolicy(req("/policy", "POST", { version: policy.version, challenge: policy.challenge + "x" }))).status).toBe(403);
    expect((await acceptPolicy(req("/policy", "POST", { version: policy.version, challenge: policy.challenge }))).status).toBe(200);
    expect((await readProduct(req("/product", "GET", undefined, { "BodyCast-Policy-Read-And-Accepted-See-GET-Api-V1-Agent-Policy": "old" }), ctx)).status).toBe(403);
    const response = await readProduct(req("/product", "GET"), ctx);
    expect(response.status).toBe(200);
    const product = (await response.json()).product;
    expect((await correctProduct(req("/product", "PATCH", { expectedVersion: product.version, delete: true }), ctx)).status).toBe(400);
    const searchResponse = await searchProducts(req("/search", "POST", { queries: ["Яйце"] }));
    expect(searchResponse.status).toBe(200);
    const search = await searchResponse.json();
    const found = search.results.flatMap((result: { products: Array<{ id: string; name: string; nameUa: string | null }> }) => result.products)
      .find((item: { id: string }) => item.id === productId);
    expect(found).toMatchObject({ id: productId, name: "Яйце" });
    const body = { entries: ["2043-06-16", "2043-06-17"].map(date => ({
      date, mealSlot: "breakfast", productId: found?.id ?? productId, displayName: "Яйце", amount: { unit: "g", value: 100 },
    })) };
    const batchKey = randomUUID();
    const send = () => batch(req("/batch", "POST", body, { "idempotency-key": batchKey }));
    const first = await send();
    expect(first.status).toBe(201);
    const saved = await first.json();
    expect(saved.results.map((r: { status: string }) => r.status)).toEqual(["created", "created"]);
    expect(await (await send()).json()).toEqual(saved);
    expect(await db.calorieDiaryEntry.count({ where: { profileId, date: { in: ["2043-06-16", "2043-06-17"] } } })).toBe(2);
  });
  it("rejects a sequence of agent changes that exceeds the original value limit", async () => {
    const initial = await getAgentProduct(productId);
    if (!initial) throw Error("Missing test product");
    const first = await patchAgentProduct(profileId, productId, { expectedVersion: initial.version, fibreG: 15 });
    expect(first.status).toBe(200);
    const next = await getAgentProduct(productId);
    if (!next) throw Error("Missing test product");
    expect(await patchAgentProduct(profileId, productId, { expectedVersion: next.version, fibreG: 25 }))
      .toEqual({ status: 422, error: "correction_requires_review" });
  });
  it("protects the website correction path against impossible values", async () => {
    await db.food_catalog_products.update({ where: { id: productId }, data: { profile_id: profileId } });
    const repository = new PrismaFoodCatalogRepository(db, profileId);
    const correction = { name: "Яйце", brand: null, caloriesKcal: 140, proteinG: 12, fatG: 10, carbsG: 0.5 };
    expect(await repository.correctProduct(profileId, productId, { ...correction, caloriesKcal: 100000 })).toEqual({ status: "invalid" });
    expect((await repository.correctProduct(profileId, productId, { ...correction, fibreG: 0 })).status).toBe("ok");
  });
  it("stores and deduplicates confirmed package barcodes without replacing another product", async () => {
  const first = "qa-barcode:" + randomUUID(), second = "qa-barcode:" + randomUUID();
  const values = { unit: "g" as const, caloriesKcal: 100, proteinG: 5, fatG: 0, carbsG: 20, fibreG: 1, portions: [] };
  try {
    await foodCatalogService.createAiProduct({ ...values, id: first, name: "Synthetic Penne", brand: "QA" });
    await foodCatalogService.createAiProduct({ ...values, id: second, name: "Synthetic Rice", brand: "QA" });
    expect(await attachAgentProductBarcode(profileId, first, "2999999999915", "Synthetic Penne", "QA")).toBe(true);
    expect(await attachAgentProductBarcode(profileId, second, "2999999999915", "Synthetic Rice", "QA")).toBe(false);
    expect(await attachAgentProductBarcode(profileId, first, "2999999999922", "Synthetic Penne", "QA")).toBe(false);
    expect((await foodCatalogService.productByBarcode("02999999999915"))?.id).toBe(first);
    expect(await foodCatalogService.createAiProduct({ ...values, id: "qa-barcode:" + randomUUID(), name: "Duplicate", barcode: "2999999999915" })).toBeNull();
    expect(await db.food_catalog_corrections.count({ where: { product_id: first, profile_id: profileId } })).toBe(1);
  } finally {
    await db.$executeRaw`DELETE FROM food_catalog_products WHERE id IN (${first}, ${second})`;
  }
});
});
