import { beforeEach, describe, expect, it, vi } from "vitest";

const agent = vi.hoisted(() => ({ resolveCalorieAgentKey: vi.fn() }));
const service = vi.hoisted(() => ({ createQuick: vi.fn() }));
const limit = vi.hoisted(() => ({ consumeApplicationAuthLimit: vi.fn() }));

vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => agent);
vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({ calorieDiaryService: service }));
vi.mock("@/modules/auth/rate-limit", () => limit);

import { OPTIONS, POST } from "@/app/api/v1/agent/calorie-diary/route";
import { AgentQuickEntrySchema, DiaryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";

const url = "http://localhost/api/v1/agent/calorie-diary";
const key = "bc_agent_abcdefghijklmnopqrst.secretSECRETsecret_value-123";
const intake = { name: "Яблуко 100 г", caloriesKcal: 52, proteinG: 0.3, fatG: 0.2, carbsG: 14 };

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "Idempotency-Key": "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f", ...headers },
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

  it("writes one quick entry marked as AI-written, for the key's profile", async () => {
    const response = await POST(post({ ...intake, mealSlot: "lunch", date: "2026-12-10" }));
    expect(response.status).toBe(201);
    expect(service.createQuick).toHaveBeenCalledWith(42, expect.objectContaining({ name: intake.name, mealSlot: "lunch", date: "2026-12-10", caloriesKcal: 52 }), "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f", { aiAssisted: true });
  });

  it("uses today and the snack slot when the agent does not say", async () => {
    await POST(post(intake));
    const input = service.createQuick.mock.calls[0]?.[1];
    expect(input.mealSlot).toBe("snack");
    expect(input.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("requires an Idempotency-Key and rejects malformed nutrition", async () => {
    const withoutKey = new Request(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(intake) });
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
