import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  principal: vi.fn(), list: vi.fn(), create: vi.fn(), updateAmount: vi.fn(), remove: vi.fn(),
}));
vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: mocks.principal,
  isTrustedOrigin: () => true,
  originRejected: () => Response.json({ error: "origin_not_allowed" }, { status: 403 }),
}));
vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({ calorieDiaryService: {
  list: mocks.list, create: mocks.create, updateAmount: mocks.updateAmount, delete: mocks.remove,
} }));

import { GET, POST } from "@/app/api/v1/calorie-diary/route";
import { DELETE, PATCH } from "@/app/api/v1/calorie-diary/[id]/route";

describe("calorie diary routes", () => {
  beforeEach(() => {
    mocks.principal.mockReset().mockResolvedValue({ profileId: 31, userId: "u31", method: "session" });
    mocks.list.mockReset().mockResolvedValue({ entries: [], totals: { caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0 } });
    mocks.create.mockReset().mockResolvedValue({ id: 4, date: "2026-12-11" });
    mocks.updateAmount.mockReset().mockResolvedValue({ id: 4, amount: 25 });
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
      caloriesKcal: 380, proteinG: 13, fatG: null, carbsG: 68 };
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

  it("keeps updates and deletes profile scoped", async () => {
    const response = await PATCH(new Request("https://bodycast.test/api/v1/calorie-diary/4", {
      method: "PATCH", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify({ amount: 25 }),
    }), { params: Promise.resolve({ id: "4" }) });
    expect(response.status).toBe(200);
    expect(mocks.updateAmount).toHaveBeenCalledWith(31, 4, 25);
    expect((await DELETE(new Request("https://bodycast.test/api/v1/calorie-diary/4", { method: "DELETE", headers: { origin: "https://bodycast.test" } }), {
      params: Promise.resolve({ id: "4" }),
    })).status).toBe(204);
    expect(mocks.remove).toHaveBeenCalledWith(31, 4);
  });
});
