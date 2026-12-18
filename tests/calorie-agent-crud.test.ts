import { consentHeaders } from "./helpers/agent-consent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const agent = vi.hoisted(() => ({ resolveCalorieAgentKey: vi.fn() }));
const service = vi.hoisted(() => ({ agentEntry: vi.fn(), agentUpdate: vi.fn(), delete: vi.fn() }));
const norms = vi.hoisted(() => ({ get: vi.fn() }));
const limit = vi.hoisted(() => ({ consumeApplicationAuthLimit: vi.fn() }));

vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => agent);
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({ hasAcceptedAgentPolicy: async () => true, acceptAgentPolicy: vi.fn() }));
vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({ calorieDiaryService: service }));
vi.mock("@/modules/calorie-diary/agent-norms.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/calorie-diary/agent-norms.service")>()),
  agentNormsService: norms,
}));
vi.mock("@/modules/auth/rate-limit", () => limit);

import * as entryRoute from "@/app/api/v1/agent/calorie-diary/entries/[id]/route";
import * as normsRoute from "@/app/api/v1/agent/calorie-diary/norms/route";
import { OPTIONS } from "@/app/api/v1/agent/calorie-diary/route";
import { AgentEntryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { AGENT_RESPONSE_POLICY } from "@/modules/calorie-diary/agent-response-policy";
import { AgentNormsService, toAgentNorms } from "@/modules/calorie-diary/agent-norms.service";

const base = "http://localhost/api/v1/agent/calorie-diary";
const key = "bc_agent_abcdefghijklmnopqrst.secretSECRETsecret_value-123";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const send = (method: string, path: string, body?: unknown, auth: string | null = `Bearer ${key}`) => new Request(`${base}${path}`, {
  method,
  headers: { ...consentHeaders, ...(auth ? { authorization: auth } : {}), "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const entry = { id: 9, name: "Soup", brand: null, mealSlot: "lunch", amount: 100, unit: "g", caloriesKcal: 120, proteinG: 4, fatG: 3, carbsG: 18, fibreG: 3, quick: true, aiAssisted: true, portionLabel: null, portionCount: null };

beforeEach(() => {
  vi.clearAllMocks();
  agent.resolveCalorieAgentKey.mockResolvedValue({ profileId: 42, keyId: "key-1" });
  limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: true, retryAfter: null });
  service.agentEntry.mockResolvedValue({ date: "2026-12-14", entry });
  service.agentUpdate.mockResolvedValue({ date: "2026-12-14", entry });
  service.delete.mockResolvedValue(true);
});

describe("agent entry routes: key and limit", () => {
  it("refuse a missing or revoked key before touching any entry", async () => {
    for (const [handler, method, body] of [[entryRoute.GET, "GET"], [entryRoute.PATCH, "PATCH", { name: "x" }], [entryRoute.DELETE, "DELETE"]] as const) {
      expect((await handler(send(method, "/entries/9", body, null), ctx("9"))).status).toBe(401);
    }
    agent.resolveCalorieAgentKey.mockResolvedValue(null);
    expect((await entryRoute.DELETE(send("DELETE", "/entries/9"), ctx("9"))).status).toBe(401);
    expect(service.agentEntry).not.toHaveBeenCalled();
    expect(service.agentUpdate).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });
  it("share the per-key budget with the other agent routes", async () => {
    limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: false, retryAfter: 17 });
    const response = await entryRoute.GET(send("GET", "/entries/9"), ctx("9"));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("17");
    expect(limit.consumeApplicationAuthLimit).toHaveBeenCalledWith("bodycast:agent-calorie:key-1", 60, 60);
    expect((await normsRoute.GET(send("GET", "/norms"))).status).toBe(429);
  });
  it("allow every method in the browser preflight", () => {
    for (const preflight of [OPTIONS(), entryRoute.OPTIONS(), normsRoute.OPTIONS()]) {
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-methods")).toMatch(/GET.*POST.*PATCH.*DELETE/);
    }
  });
});

describe("agent entry read, change and delete", () => {
  it("reads one entry of the key's own profile, with its day", async () => {
    const response = await entryRoute.GET(send("GET", "/entries/9"), ctx("9"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ date: "2026-12-14", entry, agentPolicy: AGENT_RESPONSE_POLICY });
    expect(service.agentEntry).toHaveBeenCalledWith(42, 9);
  });
  it("answers 404 for an entry that is not the owner's and for an id that is not a positive integer", async () => {
    service.agentEntry.mockResolvedValue(null);
    expect((await entryRoute.GET(send("GET", "/entries/9"), ctx("9"))).status).toBe(404);
    for (const id of ["0", "-1", "1.5", "abc", "9007199254740993", ""]) {
      expect((await entryRoute.GET(send("GET", `/entries/${id}`), ctx(id))).status, id).toBe(404);
      expect((await entryRoute.DELETE(send("DELETE", `/entries/${id}`), ctx(id))).status, id).toBe(404);
    }
    expect(service.delete).not.toHaveBeenCalled();
  });
  it("changes any field of an entry, fibre included, scoped to the key's profile", async () => {
    const patch = { name: "Soup bigger", date: "2026-12-13", mealSlot: "dinner", caloriesKcal: 300, proteinG: 10, fatG: 8, carbsG: 40, fibreG: 0 };
    const response = await entryRoute.PATCH(send("PATCH", "/entries/9", patch), ctx("9"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ updated: true, date: "2026-12-14", entry: { id: 9 } });
    expect(service.agentUpdate).toHaveBeenCalledWith(42, 9, patch);
  });
  it("refuses an empty, unknown, negative or unknown-valued change", async () => {
    for (const body of [{}, { fibreG: null }, { fibreG: -1 }, { caloriesKcal: "300" }, { id: 4 }, { aiAssisted: false }, { date: "2026-02-31" }, { mealSlot: "brunch" }, { amount: 0 }]) {
      expect((await entryRoute.PATCH(send("PATCH", "/entries/9", body), ctx("9"))).status, JSON.stringify(body)).toBe(400);
    }
    expect(service.agentUpdate).not.toHaveBeenCalled();
  });
  it("maps a locked amount to 422 and a missing entry to 404", async () => {
    service.agentUpdate.mockRejectedValueOnce(Object.assign(new Error("x"), { name: "DiaryQuickEntryAmountError" }));
    expect((await entryRoute.PATCH(send("PATCH", "/entries/9", { amount: 5 }), ctx("9"))).status).toBe(422);
    service.agentUpdate.mockRejectedValueOnce(Object.assign(new Error("x"), { name: "DiaryPortionAmountError" }));
    expect((await entryRoute.PATCH(send("PATCH", "/entries/9", { amount: 5 }), ctx("9"))).status).toBe(422);
    service.agentUpdate.mockResolvedValueOnce(null);
    expect((await entryRoute.PATCH(send("PATCH", "/entries/9", { name: "x" }), ctx("9"))).status).toBe(404);
    service.agentUpdate.mockRejectedValueOnce(new Error("db"));
    expect((await entryRoute.PATCH(send("PATCH", "/entries/9", { name: "x" }), ctx("9"))).status).toBe(500);
  });
  it("deletes an entry once and answers 404 the second time", async () => {
    const first = await entryRoute.DELETE(send("DELETE", "/entries/9"), ctx("9"));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ deleted: true, id: 9, agentPolicy: AGENT_RESPONSE_POLICY });
    expect(service.delete).toHaveBeenCalledWith(42, 9);
    service.delete.mockResolvedValue(false);
    expect((await entryRoute.DELETE(send("DELETE", "/entries/9"), ctx("9"))).status).toBe(404);
  });
  it("accepts a stated zero for fibre and every nutrient", () => {
    expect(AgentEntryPatchSchema.safeParse({ fibreG: 0, caloriesKcal: 0 }).success).toBe(true);
  });
});

describe("agent norms", () => {
  const goals = { mode: "percent", calorieGoalKcal: 2000, proteinPercent: 30, fatPercent: 30, carbsPercent: 40, proteinG: null, fatG: null, carbsG: null } as const;
  const fibre = { fibreTracking: false, reference: { version: "fibre-intake-reference-v1", grams: 38, ageYears: 36 } } as const;

  it("states the owner's goals and the fibre norm, and fibre even while the owner's switch is off", () => {
    const result = toAgentNorms({ today: "2026-12-14", goals, fibre });
    expect(result.targets).toEqual({ caloriesKcal: 2000, proteinG: 150, fatG: 2000 * 0.3 / 9, carbsG: 200, fibreG: 38 });
    expect(result.fibre).toMatchObject({ targetG: 38, referenceVersion: "fibre-intake-reference-v1", ageYears: 36, shownToOwner: false });
    expect(result.goals).toEqual(goals);
  });
  it("says when the owner sees fibre in the app", () => {
    expect(toAgentNorms({ today: "2026-12-14", goals, fibre: { ...fibre, fibreTracking: true } }).fibre.shownToOwner).toBe(true);
  });
  it("leaves unset goals and an unknown fibre norm null, never zero", () => {
    const result = toAgentNorms({ today: "2026-12-14", goals: { ...goals, mode: null, calorieGoalKcal: null, proteinPercent: null, fatPercent: null, carbsPercent: null }, fibre: { fibreTracking: true, reference: null } });
    expect(result.goals).toBeNull();
    expect(result.targets).toEqual({ caloriesKcal: null, proteinG: null, fatG: null, carbsG: null, fibreG: null });
    expect(result.fibre).toMatchObject({ targetG: null, referenceVersion: null, ageYears: null });
    expect(result.fibre.note).toMatch(/date of birth/);
  });
  it("is read from the goals and fibre services with today's date", async () => {
    const instance = new AgentNormsService({ get: vi.fn().mockResolvedValue(goals) } as never, { get: vi.fn().mockResolvedValue(fibre) } as never, () => "2026-12-14");
    expect(await instance.get(42)).toMatchObject({ asOf: "2026-12-14", targets: { caloriesKcal: 2000, fibreG: 38 } });
  });
  it("is served to a valid key for its own profile only", async () => {
    norms.get.mockResolvedValue({ asOf: "2026-12-14" });
    const response = await normsRoute.GET(send("GET", "/norms"));
    expect(response.status).toBe(200);
    expect(norms.get).toHaveBeenCalledWith(42);
    expect((await normsRoute.GET(send("GET", "/norms", undefined, null))).status).toBe(401);
    norms.get.mockRejectedValue(new Error("db"));
    expect((await normsRoute.GET(send("GET", "/norms"))).status).toBe(500);
  });
});
