import { isValidGtin } from "./product-barcode";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy-version";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import type { FoodCatalogProduct } from "./food-catalog.types";
import { agentProductChange, productAuditDiff, productVersion, NUTRIENT_KEYS, type AgentCorrectionReference, type AgentProductPatch } from "./agent-product-rules";
import { ukrainianNameForProduct } from "./food-name-ua-index";

type Db = Pick<Prisma.TransactionClient, "$queryRaw">;
async function readProduct(db: Db, id: string): Promise<FoodCatalogProduct | null> {
  const rows = await db.$queryRaw<FoodCatalogProduct[]>(Prisma.sql`
    SELECT id, name, brand, barcode, unit, calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
           fat_g AS "fatG", carbs_g AS "carbsG", fibre_g AS "fibreG", fibre_untracked AS "fibreUntracked"
    FROM food_catalog_products WHERE id = ${id} AND duplicate_of IS NULL
  `);
  const product = rows[0];
  if (!product) return null;
  const portions = await db.$queryRaw<NonNullable<FoodCatalogProduct["portions"]>>(Prisma.sql`
    SELECT sort_order AS "sortOrder", label, amount FROM food_catalog_portions
    WHERE product_id = ${id} ORDER BY sort_order
  `);
  return { ...product, nameUa: ukrainianNameForProduct(product), portions };
}

export function agentProductView(product: FoodCatalogProduct) {
  return { ...product, fibreUnknown: product.fibreG == null, version: productVersion(product) };
}
export async function getAgentProduct(id: string) {
  const product = await readProduct(prisma, id);
  return product ? agentProductView(product) : null;
}

// Compare with the first agent change since the last human correction, so a
// series of small agent changes cannot bypass the review threshold.
async function correctionReference(db: Db, id: string): Promise<AgentCorrectionReference> {
  const rows = await db.$queryRaw<Array<{ previous: Record<string, unknown>; changed: Record<string, unknown> }>>(Prisma.sql`
    SELECT previous, changed FROM food_catalog_corrections
    WHERE product_id = ${id} AND changed->>'_actor' = 'agent'
      AND id > COALESCE((SELECT MAX(id) FROM food_catalog_corrections
        WHERE product_id = ${id} AND changed->>'_actor' IS DISTINCT FROM 'agent'), 0)
    ORDER BY id ASC
  `);
  const reference: AgentCorrectionReference = { nutrients: {}, portions: new Map() };
  for (const { previous, changed } of rows) {
    for (const key of NUTRIENT_KEYS) {
      if (reference.nutrients[key] !== undefined) continue;
      const value = typeof previous[key] === "number" ? previous[key] : changed[key];
      if (typeof value === "number") reference.nutrients[key] = value;
    }
    for (const list of [previous.portions, changed.portions]) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item && typeof item.sortOrder === "number" && typeof item.amount === "number" && !reference.portions.has(item.sortOrder)) {
          reference.portions.set(item.sortOrder, item.amount);
        }
      }
    }
  }
  return reference;
}

export async function patchAgentProduct(profileId: number, id: string, patch: AgentProductPatch) {
  return prisma.$transaction(async tx => {
    // All changes and the audit share the product lock and transaction.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM food_catalog_products WHERE id = ${id} FOR UPDATE`);
    const before = await readProduct(tx, id);
    if (!before) return { status: 404, error: "not_found" } as const;
    if (productVersion(before) !== patch.expectedVersion) return { status: 409, error: "product_changed" } as const;
    const result = agentProductChange(before, patch, await correctionReference(tx, id));
    if (!result.ok) return { status: 422, error: result.error } as const;
    const after = result.product;
    const diff = productAuditDiff(before, after);
    await tx.$executeRaw(Prisma.sql`
      UPDATE food_catalog_products SET calories_kcal = ${after.caloriesKcal}::double precision,
        protein_g = ${after.proteinG}::double precision, fat_g = ${after.fatG}::double precision,
        carbs_g = ${after.carbsG}::double precision, fibre_g = ${after.fibreG ?? null}::double precision,
        fibre_untracked = CASE WHEN ${patch.fibreG !== undefined} THEN FALSE ELSE fibre_untracked END,
        quality_flags = CASE WHEN 'user-corrected' = ANY(quality_flags) THEN quality_flags ELSE array_append(quality_flags, 'user-corrected') END,
        updated_at = NOW() WHERE id = ${id}
    `);
    if ("portions" in diff.changed) {
      for (const portion of after.portions ?? []) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO food_catalog_portions (product_id, sort_order, label, amount)
          VALUES (${id}, ${portion.sortOrder}, ${portion.label}, ${portion.amount})
          ON CONFLICT (product_id, sort_order) DO UPDATE SET amount = EXCLUDED.amount
        `);
      }
    }
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO food_catalog_corrections (product_id, profile_id, previous, changed)
      VALUES (${id}, ${profileId}, ${JSON.stringify(diff.previous)}::jsonb, ${JSON.stringify({ ...diff.changed, _actor: "agent", _policyVersion: AGENT_POLICY_VERSION })}::jsonb)
    `);
    return { status: 200, product: agentProductView(after) } as const;
  });
}

export async function attachAgentProductBarcode(profileId: number, id: string, barcode: string, name: string, brand: string | null) {
  if (!isValidGtin(barcode)) return false;
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM food_catalog_products WHERE id = ${id} FOR UPDATE`);
      const product = await readProduct(tx, id);
      if (!product || product.name !== name || product.brand !== brand) return false;
      if (product.barcode === barcode) return true;
      if (product.barcode) return false;
      const key = barcode.replace(/^0+/, "");
      const taken = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM food_catalog_products WHERE barcode IS NOT NULL AND ltrim(barcode, '0') = ${key} LIMIT 1
      `);
      if (taken.length) return false;
      await tx.$executeRaw(Prisma.sql`UPDATE food_catalog_products SET barcode = ${barcode}, updated_at = NOW() WHERE id = ${id}`);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO food_catalog_corrections (product_id, profile_id, previous, changed)
        VALUES (${id}, ${profileId}, '{"barcode":null}'::jsonb,
          ${JSON.stringify({ barcode, _actor: "agent", _policyVersion: AGENT_POLICY_VERSION })}::jsonb)
      `);
      return true;
    });
  } catch (error) {
    // A concurrent insert can win the unique barcode index after the lookup.
    const taken = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM food_catalog_products WHERE barcode IS NOT NULL AND ltrim(barcode, '0') = ${barcode.replace(/^0+/, "")} LIMIT 1
    `);
    if (taken.length) return taken[0].id === id;
    throw error;
  }
}
