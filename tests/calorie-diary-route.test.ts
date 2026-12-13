import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  principal: vi.fn(), list: vi.fn(), create: vi.fn(), createQuick: vi.fn(), update: vi.fn(), remove: vi.fn(),
}));
vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: mocks.principal,
  isTrustedOrigin: () => true,
  originRejected: () => Response.json({ error: "origin_not_allowed" }, { status: 403 }),
}));
vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({ calorieDiaryService: {
  list: mocks.list, create: mocks.create, createQuick: mocks.createQuick, update: mocks.update, delete: mocks.remove,
} }));

import { GET, POST } from "@/app/api/v1/calorie-diary/route";
import { POST as POST_QUICK } from "@/app/api/v1/calorie-diary/quick/route";
import { DELETE, PATCH } from "@/app/api/v1/calorie-diary/[id]/route";

describe("calorie diary routes", () => {
  beforeEach(() => {
    mocks.principal.mockReset().mockResolvedValue({ profileId: 31, userId: "u31", method: "session" });
    mocks.list.mockReset().mockResolvedValue({ entries: [], totals: { caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0 } });
    mocks.create.mockReset().mockResolvedValue({ id: 4, date: "2026-12-11" });
    mocks.createQuick.mockReset().mockResolvedValue({ id: 5, quick: true });
    mocks.update.mockReset().mockResolvedValue({ id: 4, amount: 25 });
    mocks.remove.mockReset().mockResolvedValue(true);
  });

  it("requires authentication and scopes diary reads to the authenticated profile", async () => {
    mocks.principal.mockResolvedValueOnce(null);
    expect((await GET(new Request("https://bodycast.test/api/v1/calorie-diary?date=2026-12-11"))).status).toBe(401);
    const response = await GET(new Request("https://bodycast.test/api/v1/calorie-diary?date=2026-12-11"));
    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(31, "2026-12-11");
  });

  it("requires an idempotency key and forwards a validated create request", async () => {
    const body = { date: "2026-12-11", name: "Oats", brand: null, barcode: null, amount: 50, unit: "g", basisAmount: 100,
      caloriesKcal: 380, proteinG: 13, fatG: null, carbsG: 68, mealSlot: "breakfast" };
    const make = (key?: string) => new Request("https://bodycast.test/api/v1/calorie-diary", {
      method: "POST", headers: { origin: "https://bodycast.test", "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body),
    });
    expect((await POST(make())).status).toBe(428);
    const key = "00000000-0000-4000-8000-000000000001";
    const response = await POST(make(key));
    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(31, body, key);
    expect(await response.json()).toEqual({ entry: { id: 4, date: "2026-12-11" } });
  });

  it("creates a one-off macro entry only with a valid idempotency key", async () => {
    const body = { date: "2026-12-11", name: "Cafe lunch", mealSlot: "lunch", caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70 };
    const make = (key?: string) => new Request("https://bodycast.test/api/v1/calorie-diary/quick", {
      method: "POST", headers: { origin: "https://bodycast.test", "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body),
    });
    expect((await POST_QUICK(make())).status).toBe(428);
    expect((await POST_QUICK(make("not-a-uuid"))).status).toBe(400);
    const key = "00000000-0000-4000-8000-000000000003";
    const response = await POST_QUICK(make(key));
    expect(response.status).toBe(201);
    expect(mocks.createQuick).toHaveBeenCalledWith(31, body, key);
    expect(await response.json()).toEqual({ entry: { id: 5, quick: true } });
  });

  it("keeps updates and deletes profile scoped", async () => {
    const response = await PATCH(new Request("https://bodycast.test/api/v1/calorie-diary/4", {
      method: "PATCH", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify({ amount: 25 }),
    }), { params: Promise.resolve({ id: "4" }) });
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(31, 4, { amount: 25 });
    expect((await DELETE(new Request("https://bodycast.test/api/v1/calorie-diary/4", { method: "DELETE", headers: { origin: "https://bodycast.test" } }), {
      params: Promise.resolve({ id: "4" }),
    })).status).toBe(204);
    expect(mocks.remove).toHaveBeenCalledWith(31, 4);
  });

  it("takes a catalog portion without an amount and maps a direct amount change on it to 422", async () => {
    const body = { date: "2026-12-11", name: "Kiwifruit", brand: null, barcode: null, unit: "g", basisAmount: 100,
      catalogProductId: "usda-sr-legacy:168153", portion: { position: 0, count: 2 },
      caloriesKcal: 58, proteinG: 1.06, fatG: 0.44, carbsG: 14, mealSlot: "breakfast" };
    const key = "00000000-0000-4000-8000-000000000006";
    const response = await POST(new Request("https://bodycast.test/api/v1/calorie-diary", {
      method: "POST", headers: { origin: "https://bodycast.test", "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body),
    }));
    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(31, body, key);
    mocks.update.mockRejectedValueOnce(Object.assign(new Error("locked"), { name: "DiaryPortionAmountError" }));
    const patch = await PATCH(new Request("https://bodycast.test/api/v1/calorie-diary/4", {
      method: "PATCH", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify({ amount: 25 }),
    }), { params: Promise.resolve({ id: "4" }) });
    expect(patch.status).toBe(422);
    expect(await patch.json()).toEqual({ error: "portion_entry_amount_locked" });
  });
});

describe("quick entry editing route", () => {
  beforeEach(() => {
    mocks.principal.mockReset().mockResolvedValue({ profileId: 31, userId: "u31", method: "session" });
    mocks.update.mockReset();
  });

  it("passes a name and per-100 nutrition change of a quick entry to the service", async () => {
    const patch = { name: "Кава з молоком", caloriesKcal: 40, proteinG: 2, fatG: 1.5, carbsG: 4 };
    mocks.update.mockResolvedValueOnce({ id: 9, name: patch.name, quick: true, caloriesKcal: 40 });
    const response = await PATCH(new Request("https://bodycast.test/api/v1/calorie-diary/9", {
      method: "PATCH", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify(patch),
    }), { params: Promise.resolve({ id: "9" }) });
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(31, 9, expect.objectContaining(patch));
    expect((await response.json()).entry).toMatchObject({ name: patch.name, quick: true });
  });

  it("maps editing a non-quick entry's nutrition or name to 422 quick_entry_only", async () => {
    mocks.update.mockRejectedValueOnce(Object.assign(new Error("not quick"), { name: "DiaryQuickEntryOnlyError" }));
    const response = await PATCH(new Request("https://bodycast.test/api/v1/calorie-diary/4", {
      method: "PATCH", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify({ name: "Renamed" }),
    }), { params: Promise.resolve({ id: "4" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "quick_entry_only" });
  });

  it("refuses an empty patch before it reaches the service", async () => {
    const response = await PATCH(new Request("https://bodycast.test/api/v1/calorie-diary/4", {
      method: "PATCH", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify({}),
    }), { params: Promise.resolve({ id: "4" }) });
    expect(response.status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
