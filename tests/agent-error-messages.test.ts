import { consentHeaders } from "./helpers/agent-consent";
﻿import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ key: vi.fn(), limit: vi.fn(), batch: vi.fn() }));
vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => ({ resolveCalorieAgentKey: mocks.key }));
vi.mock("@/modules/calorie-diary/agent-policy.repository", () => ({ hasAcceptedAgentPolicy: async () => true }));
vi.mock("@/modules/auth/rate-limit", () => ({ consumeApplicationAuthLimit: mocks.limit }));
vi.mock("@/modules/calorie-diary/agent-batch.service", () => ({ runAgentBatch: mocks.batch }));
import { POST } from "@/app/api/v1/agent/calorie-diary/batch/route";

beforeEach(() => {
  mocks.key.mockResolvedValue({ profileId: 1, keyId: "key" });
  mocks.limit.mockResolvedValue({ allowed: true });
});
function request(key?: string, body = "{}", auth = true) {
  return new Request("http://localhost/batch", { method: "POST", headers: { ...consentHeaders, "content-type": "application/json", ...(auth ? { authorization: "Bearer token" } : {}), ...(key ? { "idempotency-key": key } : {}) }, body });
}
it("returns a message for authentication, key and body errors", async () => {
  for (const response of [await POST(request(undefined, "{}", false)), await POST(request()), await POST(request("bad")), await POST(request("6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f"))]) {
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((await response.json()).message).toMatch(/\S/);
  }
});
it("returns a message when a batch key belongs to a different payload", async () => {
  mocks.batch.mockResolvedValueOnce({ status: "conflict" });
  const body = JSON.stringify({ date: "2026-12-17", entries: [{ productId: "p", mealSlot: "lunch", amount: { unit: "g", value: 100 } }] });
  const response = await POST(request("6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f", body));
  expect(response.status).toBe(409);
  expect((await response.json()).message).toMatch(/\S/);
});

it("returns messages for malformed JSON and internal errors", async () => {
  const key = "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
  const malformed = await POST(request(key, "{"));
  expect(malformed.status).toBe(400);
  expect((await malformed.json()).message).toMatch(/\S/);
  mocks.batch.mockRejectedValueOnce(new Error("failure"));
  const body = JSON.stringify({ date: "2026-12-17", entries: [{ productId: "p", mealSlot: "lunch", amount: { unit: "g", value: 100 } }] });
  const failed = await POST(request(key, body));
  expect(failed.status).toBe(500);
  expect((await failed.json()).message).toMatch(/\S/);
});
