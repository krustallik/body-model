import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  principal: vi.fn(), update: vi.fn(), portionsForEntry: vi.fn(),
}));
vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: mocks.principal,
  isTrustedOrigin: () => true,
  originRejected: () => Response.json({ error: "origin_not_allowed" }, { status: 403 }),
}));
vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({ calorieDiaryService: {
  update: mocks.update, portionsForEntry: mocks.portionsForEntry,
} }));

import { DiaryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { PATCH } from "@/app/api/v1/calorie-diary/[id]/route";
import { GET } from "@/app/api/v1/calorie-diary/[id]/portions/route";

describe("DiaryPatchSchema portion switch", () => {
  it("accepts a switch to a catalog portion and a switch back to grams", () => {
    expect(DiaryPatchSchema.safeParse({ portion: { sortOrder: 2, count: 1 } }).success).toBe(true);
    expect(DiaryPatchSchema.safeParse({ portion: null }).success).toBe(true);
    expect(DiaryPatchSchema.safeParse({ portion: null, amount: 120 }).success).toBe(true);
  });

  it("rejects a malformed portion and unknown keys inside it", () => {
    expect(DiaryPatchSchema.safeParse({ portion: { sortOrder: -1, count: 1 } }).success).toBe(false);
    expect(DiaryPatchSchema.safeParse({ portion: { sortOrder: 0, count: 0 } }).success).toBe(false);
    expect(DiaryPatchSchema.safeParse({ portion: { sortOrder: 0, count: 1, amount: 50 } }).success).toBe(false);
  });
});

describe("calorie diary entry routes for the portion switch", () => {
  beforeEach(() => {
    mocks.principal.mockReset().mockResolvedValue({ profileId: 31, userId: "u31", method: "session" });
    mocks.update.mockReset().mockResolvedValue({ id: 4, amount: 50 });
    mocks.portionsForEntry.mockReset().mockResolvedValue([{ sortOrder: 0, label: "1 medium", amount: 61 }]);
  });

  it("forwards a portion switch to the service", async () => {
    const response = await PATCH(
      new Request("https://bodycast.test/api/v1/calorie-diary/4", {
        method: "PATCH", headers: { "content-type": "application/json", origin: "https://bodycast.test" },
        body: JSON.stringify({ portion: { sortOrder: 0, count: 2 }, mealSlot: "lunch" }),
      }),
      { params: Promise.resolve({ id: "4" }) },
    );
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(31, 4, { portion: { sortOrder: 0, count: 2 }, mealSlot: "lunch" });
  });

  it("answers 422 when the food has no such portion", async () => {
    mocks.update.mockRejectedValueOnce(Object.assign(new Error("catalog portion is unavailable for this product"), { name: "DiaryCatalogPortionUnavailableError" }));
    const response = await PATCH(
      new Request("https://bodycast.test/api/v1/calorie-diary/4", {
        method: "PATCH", headers: { "content-type": "application/json", origin: "https://bodycast.test" },
        body: JSON.stringify({ portion: { sortOrder: 9, count: 1 } }),
      }),
      { params: Promise.resolve({ id: "4" }) },
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "catalog_portion_unavailable" });
  });

  it("lists the entry's portions for the signed-in profile only", async () => {
    const response = await GET(new Request("https://bodycast.test/api/v1/calorie-diary/4/portions"), { params: Promise.resolve({ id: "4" }) });
    expect(response.status).toBe(200);
    expect(mocks.portionsForEntry).toHaveBeenCalledWith(31, 4);
    expect(await response.json()).toEqual({ portions: [{ sortOrder: 0, label: "1 medium", amount: 61 }] });

    mocks.principal.mockResolvedValueOnce(null);
    expect((await GET(new Request("https://bodycast.test/api/v1/calorie-diary/4/portions"), { params: Promise.resolve({ id: "4" }) })).status).toBe(401);
  });

  it("answers 404 for an entry that does not exist", async () => {
    mocks.portionsForEntry.mockResolvedValueOnce(null);
    expect((await GET(new Request("https://bodycast.test/api/v1/calorie-diary/99/portions"), { params: Promise.resolve({ id: "99" }) })).status).toBe(404);
  });
});
