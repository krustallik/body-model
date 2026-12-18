import { beforeEach, expect, it, vi } from "vitest";
import { authorizeAgent } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { POST } from "@/app/api/v1/agent/calorie-diary/batch/route";
import { runAgentBatch } from "@/modules/calorie-diary/agent-batch.service";
import { AGENT_RESPONSE_POLICY } from "@/modules/calorie-diary/agent-response-policy";

vi.mock("@/app/api/v1/agent/calorie-diary/agent-http", async (original) => ({
  ...await original<typeof import("@/app/api/v1/agent/calorie-diary/agent-http")>(),
  authorizeAgent: vi.fn(),
}));
vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => ({ resolveCalorieAgentKey: vi.fn() }));
vi.mock("@/modules/calorie-diary/agent-batch.service", () => ({ runAgentBatch: vi.fn() }));

const KEY = "6f1c2a3e-9b7d-4c1a-8e2f-0123456789ab";
const GOOD_BODY = { date: "2026-12-17", entries: [{ name: "Кефір", mealSlot: "breakfast", caloriesKcal: 120, proteinG: 6, fatG: 4, carbsG: 9, fibreG: 0 }] };

function request(body: unknown, headers: Record<string, string> = { "idempotency-key": KEY }): Request {
  return new Request("http://localhost/api/v1/agent/calorie-diary/batch", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authorizeAgent).mockResolvedValue({ profileId: 1 } as Awaited<ReturnType<typeof authorizeAgent>>);
});

it("authenticates before anything else", async () => {
  vi.mocked(authorizeAgent).mockResolvedValue(new Response(null, { status: 401 }));
  expect((await POST(request(GOOD_BODY))).status).toBe(401);
  expect(runAgentBatch).not.toHaveBeenCalled();
});

it("requires an Idempotency-Key header", async () => {
  const response = await POST(request(GOOD_BODY, {}));
  expect(response.status).toBe(428);
  expect(await response.json()).toEqual({ error: "idempotency_key_required", message: "The idempotency key is missing; send a UUID key.", agentPolicy: AGENT_RESPONSE_POLICY });
  expect(runAgentBatch).not.toHaveBeenCalled();
});

it("rejects an Idempotency-Key that is not a UUID", async () => {
  expect((await POST(request(GOOD_BODY, { "idempotency-key": "not-a-uuid" }))).status).toBe(400);
  expect(runAgentBatch).not.toHaveBeenCalled();
});

it("validates the body before writing", async () => {
  expect((await POST(request({ date: "2026-1-5", entries: [] }))).status).toBe(400);
  expect(runAgentBatch).not.toHaveBeenCalled();
});

it("answers 201 with one result per entry", async () => {
  vi.mocked(runAgentBatch).mockResolvedValue({ status: "created", date: "2026-12-17", results: [{ index: 0, status: "created", entryId: 9 }] });
  const response = await POST(request(GOOD_BODY));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ date: "2026-12-17", results: [{ index: 0, status: "created", entryId: 9 }], agentPolicy: AGENT_RESPONSE_POLICY });
  expect(runAgentBatch).toHaveBeenCalledWith(expect.objectContaining({ profileId: 1, batchKey: KEY }));
});

it("answers 409 when the key was used with another body", async () => {
  vi.mocked(runAgentBatch).mockResolvedValue({ status: "conflict" });
  const response = await POST(request(GOOD_BODY));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "idempotency_key_payload_mismatch", message: "The key was used with different data; use a new key.", agentPolicy: AGENT_RESPONSE_POLICY });
});
