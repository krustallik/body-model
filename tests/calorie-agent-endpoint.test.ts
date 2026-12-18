import { consentHeaders } from "./helpers/agent-consent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const agent = vi.hoisted(() => ({ resolveCalorieAgentKey: vi.fn() }));
const service = vi.hoisted(() => ({ createQuick: vi.fn(), range: vi.fn() }));
const limit = vi.hoisted(() => ({ consumeApplicationAuthLimit: vi.fn() }));

vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => agent);
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({ hasAcceptedAgentPolicy: async () => true, acceptAgentPolicy: vi.fn() }));
vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({ calorieDiaryService: service }));
vi.mock("@/modules/auth/rate-limit", () => limit);

import { GET, OPTIONS, POST } from "@/app/api/v1/agent/calorie-diary/route";
import { AgentQuickEntrySchema, DiaryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";

const url = "http://localhost/api/v1/agent/calorie-diary";
const key = "bc_agent_abcdefghijklmnopqrst.secretSECRETsecret_value-123";
const intake = { name: "Яблуко", quickReason: "unidentified_dish", caloriesKcal: 52, proteinG: 0.3, fatG: 0.2, carbsG: 14, fibreG: 2.4 };
// What an agent that still calls the endpoint the old way sends: no fibre.
const { fibreG: _fibre, ...oldWayIntake } = intake;

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { ...consentHeaders, "content-type": "application/json", authorization: `Bearer ${key}`, "Idempotency-Key": "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f", ...headers },
    body: JSON.stringify(body),
  });
}

describe("agent calorie-diary endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agent.resolveCalorieAgentKey.mockResolvedValue({ profileId: 42, keyId: "key-1" });
    limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: true, retryAfter: null });
    service.createQuick.mockResolvedValue({ id: 7, name: intake.name, quick: true, aiAssisted: true });
  });

  it("answers the browser preflight so any origin can call it with its own key", async () => {
    const response = OPTIONS();
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-headers")).toContain("authorization");
  });

  it("refuses a missing, malformed or revoked key", async () => {
    expect((await POST(new Request(url, { method: "POST", body: "{}" }))).status).toBe(401);
    agent.resolveCalorieAgentKey.mockResolvedValueOnce(null);
    expect((await POST(post(intake))).status).toBe(401);
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it.each(["Kiwi + banana", "Kiwi X3", "Kiwi ×3", "Яйце/перепілчине"])("rejects combined name %s", async (name) => {
    const response = await POST(post({ ...intake, name }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "name_not_specific", reason: "combined_items", message: expect.any(String) });
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("rejects size words with an actionable message", async () => {
    const response = await POST(post({ ...intake, name: "Банан великий" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "name_not_specific", reason: "size_word", message: expect.any(String) });
  });

  it("writes one quick entry marked as AI-written, for the key's profile", async () => {
    const response = await POST(post({ ...intake, mealSlot: "lunch", date: "2026-12-10" }));
    expect(response.status).toBe(201);
    expect(service.createQuick).toHaveBeenCalledWith(42, expect.objectContaining({ name: intake.name, mealSlot: "lunch", date: "2026-12-10", caloriesKcal: 52, fibreG: 2.4 }), "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f", { aiAssisted: true });
  });

  it("says written: true next to the entry, so an agent can tell a save from an instruction", async () => {
    const body = await (await POST(post(intake))).json();
    expect(body.written).toBe(true);
    expect(body.entry).toMatchObject({ id: 7 });
  });

  it("answers an old-style call without fibre with an instruction, not an error, and saves nothing", async () => {
    const response = await POST(post(oldWayIntake));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ written: false, status: "fibre_required" });
    expect(body.error).toBeUndefined();
    expect(body.instruction).toContain("fibreG");
    expect(body.required).toContain("fibreG");
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("treats fibreG: null like a missing one and asks again", async () => {
    const body = await (await POST(post({ ...intake, fibreG: null }))).json();
    expect(body).toMatchObject({ written: false, status: "fibre_required" });
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("accepts a stated zero as a real value", async () => {
    const response = await POST(post({ ...intake, fibreG: 0 }));
    expect(response.status).toBe(201);
    expect(service.createQuick).toHaveBeenCalledWith(42, expect.objectContaining({ fibreG: 0 }), expect.any(String), { aiAssisted: true });
  });

  it("gives an example in the instruction that the endpoint itself accepts", async () => {
    const body = await (await POST(post(oldWayIntake))).json();
    expect(AgentQuickEntrySchema.safeParse(body.example).success).toBe(true);
    expect(typeof body.example.fibreG).toBe("number");
    service.createQuick.mockClear();
    expect((await POST(post(body.example))).status).toBe(201);
  });

  it("still refuses a bad fibre value with a validation error", async () => {
    expect((await POST(post({ ...intake, fibreG: -1 }))).status).toBe(400);
    expect((await POST(post({ ...intake, fibreG: "2" }))).status).toBe(400);
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("uses today and the snack slot when the agent does not say", async () => {
    await POST(post(intake));
    const input = service.createQuick.mock.calls[0]?.[1];
    expect(input.mealSlot).toBe("snack");
    expect(input.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("requires an Idempotency-Key and rejects malformed nutrition", async () => {
    const withoutKey = new Request(url, { method: "POST", headers: { ...consentHeaders, "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(intake) });
    expect((await POST(withoutKey)).status).toBe(428);
    expect((await POST(post({ ...intake, caloriesKcal: -1 }))).status).toBe(400);
    expect((await POST(post({ ...intake, unexpected: true }))).status).toBe(400);
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("limits each key per minute", async () => {
    limit.consumeApplicationAuthLimit.mockResolvedValueOnce({ allowed: false, retryAfter: 30 });
    const response = await POST(post(intake));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(limit.consumeApplicationAuthLimit).toHaveBeenCalledWith(expect.stringContaining("key-1"), 60, 60);
  });
});

describe("agent calorie-diary read endpoint", () => {
  const range = `${url}?from=2026-12-10&to=2026-12-11`;
  const auth = { ...consentHeaders, authorization: `Bearer ${key}` };

  beforeEach(() => {
    vi.clearAllMocks();
    agent.resolveCalorieAgentKey.mockResolvedValue({ profileId: 42, keyId: "key-1" });
    limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: true, retryAfter: null });
    service.createQuick.mockResolvedValue({ id: 7, name: intake.name, quick: true, aiAssisted: true });
    service.range.mockResolvedValue({ from: "2026-12-10", to: "2026-12-11", timezone: "Europe/Bratislava", days: [], summary: {} });
  });

  it("refuses a missing, malformed or revoked key without reading the diary", async () => {
    const missing = await GET(new Request(range));
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("Bearer");
    agent.resolveCalorieAgentKey.mockResolvedValueOnce(null);
    expect((await GET(new Request(range, { headers: { authorization: "Bearer bc_agent_nope" } }))).status).toBe(401);
    agent.resolveCalorieAgentKey.mockResolvedValueOnce(null);
    expect((await GET(new Request(range, { headers: auth }))).status).toBe(401);
    expect(service.range).not.toHaveBeenCalled();
  });

  it("reads with the same key that writes: one key, POST and GET", async () => {
    const write = await POST(post(intake));
    expect(write.status).toBe(201);
    const read = await GET(new Request(range, { headers: auth }));
    expect(read.status).toBe(200);
    expect(agent.resolveCalorieAgentKey).toHaveBeenCalledWith(key);
    expect(agent.resolveCalorieAgentKey).toHaveBeenCalledTimes(2);
    expect(service.range).toHaveBeenCalledWith(42, { from: "2026-12-10", to: "2026-12-11" });
  });

  it("returns the diary of the key's profile with its time zone and no internal fields", async () => {
    service.range.mockResolvedValueOnce({ from: "2026-12-10", to: "2026-12-10", timezone: "Europe/Bratislava", days: [{ date: "2026-12-10", hasData: false, entries: [], totals: null, bySlot: {} }], summary: { daysWithData: 0, daysWithoutData: 1, averagePerLoggedDay: { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null } } });
    const response = await GET(new Request(`${url}?from=2026-12-10&to=2026-12-10`, { headers: auth }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(service.range).toHaveBeenCalledWith(42, { from: "2026-12-10", to: "2026-12-10" });
    const body = await response.json();
    expect(body.timezone).toBe("Europe/Bratislava");
    expect(body.days[0]).toEqual({ date: "2026-12-10", hasData: false, entries: [], totals: null, bySlot: {} });
  });

  it("accepts a range of exactly 366 days and refuses the 367th", async () => {
    expect((await GET(new Request(`${url}?from=2026-01-01&to=2027-01-01`, { headers: auth }))).status).toBe(200);
    expect((await GET(new Request(`${url}?from=2026-01-01&to=2027-01-02`, { headers: auth }))).status).toBe(400);
  });

  it("refuses a reversed range, a bad or impossible date, a missing bound, unknown and repeated parameters", async () => {
    const bad = [
      `${url}?from=2026-12-11&to=2026-12-10`,
      `${url}?from=2026-12-10&to=2026-02-30`,
      `${url}?from=2026-12-1&to=2026-12-10`,
      `${url}?from=2026-12-10`,
      `${url}?from=2026-12-10&to=2026-12-10&limit=5`,
      `${url}?from=2026-12-10&from=2026-12-09&to=2026-12-10`,
      `${url}?from=2026-12-10&to=2026-12-10&__proto__=x`,
    ];
    for (const target of bad) {
      expect((await GET(new Request(target, { headers: auth }))).status, target).toBe(400);
    }
    expect(service.range).not.toHaveBeenCalled();
  });

  it("shares the per-key limit with writes and answers 429 with retry-after", async () => {
    limit.consumeApplicationAuthLimit.mockResolvedValueOnce({ allowed: false, retryAfter: 17 });
    const response = await GET(new Request(range, { headers: auth }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("17");
    expect(limit.consumeApplicationAuthLimit).toHaveBeenCalledWith("bodycast:agent-calorie:key-1", 60, 60);
    expect(service.range).not.toHaveBeenCalled();
  });

  it("answers the browser preflight for GET as well as POST", () => {
    expect(OPTIONS().headers.get("access-control-allow-methods")).toContain("GET");
  });
});

describe("quick entry editing schema", () => {
  it("accepts the name and nutrition of a quick entry, and still refuses an empty patch", () => {
    expect(DiaryPatchSchema.safeParse({ name: "Кава", caloriesKcal: 5, proteinG: 0, fatG: 0, carbsG: 1 }).success).toBe(true);
    expect(DiaryPatchSchema.safeParse({}).success).toBe(false);
  });

  it("gives the agent a default snack slot and no amount field", () => {
    const parsed = AgentQuickEntrySchema.parse(intake);
    expect(parsed.mealSlot).toBe("snack");
    expect(AgentQuickEntrySchema.safeParse({ ...intake, amount: 100 }).success).toBe(false);
  });
});
