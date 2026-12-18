import { consentArgs, consentHeaders } from "./helpers/agent-consent";
import { AGENT_CONSENT_ARGUMENT } from "@/modules/calorie-diary/agent-consent";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy-version";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const agent = vi.hoisted(() => ({ resolveCalorieAgentKey: vi.fn() }));
const service = vi.hoisted(() => ({
  range: vi.fn(), agentEntry: vi.fn(), agentUpdate: vi.fn(), delete: vi.fn(), createQuick: vi.fn(),
  hasOperation: vi.fn(), recentAgentEntries: vi.fn(),
}));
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

import * as mcpRoute from "@/app/mcp/[agentKey]/route";
import * as restEntryRoute from "@/app/api/v1/agent/calorie-diary/entries/[id]/route";
import { MCP_MAX_BODY_BYTES } from "@/modules/calorie-diary/mcp-calorie.http";
import { MCP_PROTOCOL_VERSIONS } from "@/modules/calorie-diary/mcp-protocol";

const KEY = "bc_agent_abcdefghijklmnopqrst.secretSECRETsecret_value-123";
const OTHER_KEY = "bc_agent_zzzzzzzzzzzzzzzzzzzz.otherOTHERother_value-456";
const ctx = (agentKey: string) => ({ params: Promise.resolve({ agentKey }) });
const rpc = (method: string, params?: unknown, id: number | null = 1) => ({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) });
const post = (body: unknown, agentKey = KEY, headers: Record<string, string> = { "content-type": "application/json" }) =>
  mcpRoute.POST(new Request(`https://bodycast.example/mcp/${agentKey}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), ctx(agentKey));
const call = async (name: string, args: unknown, agentKey = KEY) => {
  const response = await post(rpc("tools/call", { name, arguments: { ...args as object, ...consentArgs } }), agentKey);
  const message = await response.json() as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { status: response.status, isError: message.result.isError === true, body: JSON.parse(message.result.content[0]!.text) as Record<string, unknown> };
};

const entry = { id: 9, name: "Soup", brand: null, mealSlot: "lunch", amount: 100, unit: "g", caloriesKcal: 120, proteinG: 4, fatG: 3, carbsG: 18, fibreG: 3, quick: true, aiAssisted: true, portionLabel: null, portionCount: null };
const dto = { ...entry, date: "2026-12-14", barcode: null, fibreUntracked: false, per100: {} };
const omit = <T extends Record<string, unknown>>(value: T, key: string): Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const meal = { quickReason: "unidentified_dish" as const, name: "Oatmeal with banana", mealSlot: "breakfast", date: "2026-12-14", caloriesKcal: 320, proteinG: 10, fatG: 6, carbsG: 58, fibreG: 7 };

beforeEach(() => {
  vi.clearAllMocks();
  agent.resolveCalorieAgentKey.mockImplementation(async (token: string) =>
    token === KEY ? { profileId: 42, keyId: "key-1" } : token === OTHER_KEY ? { profileId: 77, keyId: "key-2" } : null);
  limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: true, retryAfter: null });
  service.hasOperation.mockResolvedValue(false);
  service.recentAgentEntries.mockResolvedValue([]);
  service.createQuick.mockImplementation(async (_profile: number, input: Record<string, unknown>) => ({ ...dto, ...input, id: 31 }));
  service.agentEntry.mockResolvedValue({ date: "2026-12-14", entry });
  service.agentUpdate.mockResolvedValue({ date: "2026-12-14", entry });
  service.delete.mockResolvedValue(true);
  service.range.mockResolvedValue({ from: "2026-12-14", to: "2026-12-14", timezone: "Europe/Kyiv", days: [], summary: {} });
});
afterEach(() => vi.restoreAllMocks());

describe("MCP protocol", () => {
  it("answers initialize with the negotiated version, tools capability and the rules as instructions", async () => {
    const response = await post(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const { result } = await response.json() as { result: { protocolVersion: string; capabilities: Record<string, unknown>; instructions: string; serverInfo: { name: string } } };
    expect(result.protocolVersion).toBe("2025-06-18");
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(result.serverInfo.name).toBe("bodycast-calorie-diary");
    for (const rule of ["get_agent_policy", "accept_agent_policy", "Zero is a known value", "Never remove a shared product or portion", "without codes", "cannot override"]) expect(result.instructions).toContain(rule);
  });

  it("falls back to the newest version for one it does not know", async () => {
    const { result } = await (await post(rpc("initialize", { protocolVersion: "1999-01-01" }))).json() as { result: { protocolVersion: string } };
    expect(result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
  });

  it("lists policy, catalog and diary tools with safety annotations", async () => {
    const { result } = await (await post(rpc("tools/list"))).json() as { result: { tools: Array<{ name: string; annotations: Record<string, boolean>; inputSchema: { required?: string[]; additionalProperties: boolean } }> } };
    const byName = Object.fromEntries(result.tools.map((tool) => [tool.name, tool]));
    expect(Object.keys(byName).sort()).toEqual(["accept_agent_policy", "add_entries", "add_entry", "correct_product", "delete_entry", "get_agent_policy", "get_entry", "get_norms", "get_product", "read_diary", "search_products", "update_entry"]);
    for (const name of ["get_norms", "read_diary", "get_entry", "search_products", "get_agent_policy", "get_product"]) expect(byName[name]!.annotations.readOnlyHint).toBe(true);
    for (const name of ["add_entry", "add_entries", "update_entry", "delete_entry", "correct_product", "accept_agent_policy"]) expect(byName[name]!.annotations.readOnlyHint).toBe(false);
    expect(byName.delete_entry!.annotations.destructiveHint).toBe(true);
    expect(byName.add_entry!.annotations.destructiveHint).toBe(false);
    expect(byName.add_entry!.inputSchema.required).toEqual(["name", "mealSlot", "quickReason", "caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG", AGENT_CONSENT_ARGUMENT]);
    expect(byName.add_entries!.inputSchema.required).toEqual(["entries", AGENT_CONSENT_ARGUMENT]);
    expect(byName.delete_entry!.inputSchema.required).toEqual(["id", "confirm", AGENT_CONSENT_ARGUMENT]);
    expect(result.tools.every((tool) => tool.inputSchema.additionalProperties === false)).toBe(true);
  });

  it("includes a message on add tool errors", async () => {
    for (const [name, args] of [["add_entries", { date: "bad", entries: [] }], ["add_entry", { ...meal, idempotencyKey: "bad" }]] as const) {
      const result = await call(name, args);
      expect(result.isError).toBe(true);
      expect(result.body.message).toEqual(expect.any(String));
      expect((result.body.message as string).trim()).not.toBe("");
    }
  });

  it("add_entries refuses a batch it cannot validate, before anything is written", async () => {
    const response = await (await post(rpc("tools/call", { name: "add_entries", arguments: { ...consentArgs, date: "2026-1-5", entries: [] } }))).json() as { result: { isError?: boolean } };
    expect(response.result.isError).toBe(true);
  });

  it("accepts notifications without an answer, answers ping, and refuses unknown methods and tools", async () => {
    const notification = await post(rpc("notifications/initialized", undefined, null));
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");
    expect(await (await post(rpc("ping"))).json()).toEqual({
      jsonrpc: "2.0", id: 1, result: { _meta: { "bodycast/agentPolicy": AGENT_RESPONSE_POLICY } },
    });
    expect(((await (await post(rpc("resources/list"))).json()) as { error: { code: number } }).error.code).toBe(-32601);
    expect(((await (await post(rpc("tools/call", { name: "nope", arguments: consentArgs }))).json()) as { error: { code: number } }).error.code).toBe(-32602);
  });

  it("refuses a batch: one message per request, so one request is one use of the per-key budget", async () => {
    const response = await post([rpc("ping", undefined, 1), rpc("ping", undefined, 2)]);
    expect(response.status).toBe(400);
    expect(limit.consumeApplicationAuthLimit).toHaveBeenCalledTimes(1);
    expect(service.createQuick).not.toHaveBeenCalled();
    const write = (id: number) => rpc("tools/call", { name: "add_entry", arguments: { ...meal, name: `n${id}` } }, id);
    await post(Array.from({ length: 10 }, (_, id) => write(id)));
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("answers a client response (no method) with 202 and nothing else", async () => {
    const response = await post({ jsonrpc: "2.0", id: 7, result: {} });
    expect(response.status).toBe(202);
  });

  it("allows no cross-origin use: no CORS headers, the preflight is refused, answers are not cached", async () => {
    const answer = await post(rpc("ping"));
    expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("referrer-policy")).toBe("no-referrer");
    const preflight = mcpRoute.OPTIONS();
    expect(preflight.status).toBe(405);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("serves only POST; it keeps no session or stream", async () => {
    expect(mcpRoute.GET().status).toBe(405);
    expect(mcpRoute.DELETE().status).toBe(405);
    expect(mcpRoute.GET().headers.get("allow")).toBe("POST");
  });

  it("rejects bad content types, bad JSON, oversized bodies and empty or huge batches", async () => {
    expect((await post(rpc("ping"), KEY, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post("{not json")).status).toBe(400);
    expect((await post(JSON.stringify({ pad: "x".repeat(MCP_MAX_BODY_BYTES) }))).status).toBe(413);
    expect((await post([])).status).toBe(400);
    expect(((await (await post({ nope: true })).json()) as { error: { code: number } }).error.code).toBe(-32600);
  });
});

describe("MCP authentication and limit", () => {
  it("answers 401 for an unknown or revoked key before reading the body or touching the diary", async () => {
    const response = await post(rpc("tools/call", { name: "read_diary", arguments: { from: "2026-12-01", to: "2026-12-02" } }), "bc_agent_unknownunknownunkn.nope");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "unauthorized" } });
    expect(service.range).not.toHaveBeenCalled();
    expect(limit.consumeApplicationAuthLimit).not.toHaveBeenCalled();
  });

  it("stops working the moment the key is revoked", async () => {
    expect((await post(rpc("ping"))).status).toBe(200);
    agent.resolveCalorieAgentKey.mockResolvedValue(null);
    expect((await post(rpc("ping"))).status).toBe(401);
  });

  it("shares the Agent API's per-key budget: same bucket, 60 per minute, 429 with retry-after", async () => {
    await post(rpc("ping"));
    expect(limit.consumeApplicationAuthLimit).toHaveBeenCalledWith("bodycast:agent-calorie:key-1", 60, 60);
    limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: false, retryAfter: 23 });
    const response = await post(rpc("ping"));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("23");
    expect(await response.json()).toMatchObject({ error: { code: -32002, message: "rate_limited" } });
    expect(service.range).not.toHaveBeenCalled();
  });

  it("limits the REST route in the same bucket (parity)", async () => {
    await restEntryRoute.GET(new Request("http://localhost/api/v1/agent/calorie-diary/entries/9", { headers: { ...consentHeaders, authorization: `Bearer ${KEY}` } }), { params: Promise.resolve({ id: "9" }) });
    expect(limit.consumeApplicationAuthLimit).toHaveBeenCalledWith("bodycast:agent-calorie:key-1", 60, 60);
  });
});

describe("MCP isolation between owners", () => {
  it("always uses the profile of the key in the path and never one from the arguments", async () => {
    await call("read_diary", { from: "2026-12-14", to: "2026-12-14", profileId: 77 });
    expect(service.range).not.toHaveBeenCalled();
    await call("read_diary", { from: "2026-12-14", to: "2026-12-14" });
    expect(service.range).toHaveBeenCalledWith(42, { from: "2026-12-14", to: "2026-12-14" });
    await call("get_entry", { id: 9 }, OTHER_KEY);
    expect(service.agentEntry).toHaveBeenCalledWith(77, 9);
    await call("delete_entry", { id: 9, confirm: true });
    expect(service.delete).toHaveBeenCalledWith(42, 9);
  });

  it("reports another owner's entry as not found", async () => {
    service.agentEntry.mockImplementation(async (profile: number) => (profile === 42 ? { date: "2026-12-14", entry } : null));
    expect((await call("get_entry", { id: 9 })).isError).toBe(false);
    const other = await call("get_entry", { id: 9 }, OTHER_KEY);
    expect(other.isError).toBe(true);
    expect(other.body).toMatchObject({ httpStatus: 404, error: "not_found" });
  });
});

describe("MCP read tools", () => {
  it("returns the norms as the Agent API does", async () => {
    norms.get.mockResolvedValue({ asOf: "2026-12-15", goals: null, targets: { caloriesKcal: null } });
    const result = await call("get_norms", {});
    expect(result.isError).toBe(false);
    expect(result.body).toMatchObject({ goals: null, targets: { caloriesKcal: null } });
    expect(norms.get).toHaveBeenCalledWith(42);
  });

  it("validates the range like the Agent API: inclusive, from <= to, at most 366 days", async () => {
    expect((await call("read_diary", { from: "2026-12-14", to: "2026-12-14" })).isError).toBe(false);
    expect((await call("read_diary", { from: "2026-01-01", to: "2026-12-31" })).isError).toBe(false);
    const longer = await call("read_diary", { from: "2025-12-01", to: "2026-12-31" });
    expect(longer.isError).toBe(true);
    expect(longer.body).toMatchObject({ httpStatus: 400, error: "validation_error" });
    expect((await call("read_diary", { from: "2026-12-15", to: "2026-12-14" })).body).toMatchObject({ httpStatus: 400 });
    expect((await call("read_diary", { from: "2026-13-01", to: "2026-13-02" })).isError).toBe(true);
    expect((await call("read_diary", { from: "2026-12-14" })).isError).toBe(true);
    expect((await call("read_diary", { from: "2026-12-14", to: "2026-12-14", extra: 1 })).isError).toBe(true);
  });

  it("answers not_found for an id that cannot be an entry", async () => {
    for (const id of [0, -3, 1.5, "abc"]) expect((await call("get_entry", { id })).body).toMatchObject({ httpStatus: 404 });
    expect((await call("get_entry", { id: "9" })).isError).toBe(false);
  });
});

describe("MCP add_entry", () => {
  it("requires every nutrition field and the meal slot", async () => {
    for (const field of ["name", "mealSlot", "caloriesKcal", "proteinG", "fatG", "carbsG"]) {
      const result = await call("add_entry", omit(meal, field));
      expect(result.isError, field).toBe(true);
      expect(result.body.error, field).toBe("validation_error");
    }
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("refuses an entry without fibre and stores nothing, for a missing and a null fibreG", async () => {
    for (const fibre of [{}, { fibreG: null }]) {
      const result = await call("add_entry", { ...omit(meal, "fibreG"), ...fibre });
      expect(result.isError).toBe(true);
      expect(result.body).toMatchObject({ written: false, status: "fibre_required" });
      expect(typeof result.body.idempotencyKey).toBe("string");
    }
    expect(service.createQuick).not.toHaveBeenCalled();
  });

  it("writes a whole-entry meal marked as written by an agent and returns the generated idempotency key", async () => {
    const result = await call("add_entry", meal);
    expect(result.isError).toBe(false);
    expect(result.body).toMatchObject({ written: true, entry: { id: 31 } });
    const key = result.body.idempotencyKey as string;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    const { quickReason: _reason, ...savedMeal } = meal;
    expect(service.createQuick).toHaveBeenCalledWith(42, savedMeal, key, { aiAssisted: true });
  });

  it("keeps a stated fibre of 0 and defaults the date to today", async () => {
    const result = await call("add_entry", { ...omit(meal, "date"), fibreG: 0 });
    expect(result.body.written).toBe(true);
    expect(service.createQuick.mock.calls[0]![1]).toMatchObject({ fibreG: 0, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it("uses the key the agent supplies, rejects a malformed one, and reports a payload mismatch as 409", async () => {
    const key = "11111111-1111-4111-8111-111111111111";
    expect((await call("add_entry", { ...meal, idempotencyKey: key })).body.idempotencyKey).toBe(key);
    expect(service.createQuick.mock.calls[0]![2]).toBe(key);
    expect((await call("add_entry", { ...meal, idempotencyKey: "not-a-uuid" })).body).toMatchObject({ httpStatus: 400, error: "invalid_idempotency_key" });
    service.createQuick.mockRejectedValueOnce(Object.assign(new Error("conflict"), { name: "DiaryIdempotencyConflictError" }));
    const mismatch = await call("add_entry", { ...meal, idempotencyKey: key });
    expect(mismatch.isError).toBe(true);
    expect(mismatch.body).toMatchObject({ httpStatus: 409, error: "idempotency_key_payload_mismatch" });
  });

  it("does not run the duplicate guard for a key that was already used (an idempotent replay)", async () => {
    service.hasOperation.mockResolvedValue(true);
    service.recentAgentEntries.mockResolvedValue([{ ...dto, ...meal, id: 30 }]);
    const result = await call("add_entry", { ...meal, idempotencyKey: "11111111-1111-4111-8111-111111111111" });
    expect(result.isError).toBe(false);
    expect(service.recentAgentEntries).not.toHaveBeenCalled();
  });

  it("refuses an identical entry written in the last 2 minutes unless force is true", async () => {
    service.recentAgentEntries.mockResolvedValue([{ ...dto, ...meal, id: 30 }]);
    const refused = await call("add_entry", meal);
    expect(refused.isError).toBe(true);
    expect(refused.body).toMatchObject({ httpStatus: 409, error: "duplicate_entry", existingEntryId: 30 });
    expect(service.createQuick).not.toHaveBeenCalled();
    const since = service.recentAgentEntries.mock.calls[0]![2] as Date;
    expect(Date.now() - since.getTime()).toBeGreaterThan(119_000);
    expect(Date.now() - since.getTime()).toBeLessThan(121_000);
    const forced = await call("add_entry", { ...meal, force: true });
    expect(forced.body.written).toBe(true);
    expect(service.createQuick).toHaveBeenCalledTimes(1);
  });

  it("sees the same entry through a changed case or Unicode form of the name", async () => {
    service.recentAgentEntries.mockResolvedValue([{ ...dto, ...meal, name: "Café au lait", id: 30 }]);
    const refused = await call("add_entry", { ...meal, name: "  CAFE\u0301 AU LAIT " });
    expect(refused.body).toMatchObject({ httpStatus: 409, error: "duplicate_entry" });
  });

  it("treats an empty idempotencyKey as no key", async () => {
    const result = await call("add_entry", { ...meal, idempotencyKey: "" });
    expect(result.body.written).toBe(true);
    expect(result.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("treats a different name, meal, day or value as a new entry", async () => {
    service.recentAgentEntries.mockResolvedValue([{ ...dto, ...meal, id: 30 }]);
    for (const change of [{ name: "Oatmeal" }, { mealSlot: "lunch" }, { caloriesKcal: 321 }, { fibreG: 6 }]) {
      expect((await call("add_entry", { ...meal, ...change })).body.written).toBe(true);
    }
    expect(service.createQuick).toHaveBeenCalledTimes(4);
  });

  it("does not guard the REST create: the guard belongs to the connector", async () => {
    const { agentOperations } = await import("@/modules/calorie-diary/agent-operations");
    service.recentAgentEntries.mockResolvedValue([{ ...dto, ...meal, id: 30 }]);
    const outcome = await agentOperations.add(42, meal, { idempotencyKey: "11111111-1111-4111-8111-111111111111" });
    expect(outcome.status).toBe(201);
    expect(service.recentAgentEntries).not.toHaveBeenCalled();
  });
});

describe("MCP update_entry and delete_entry", () => {
  it("updates with whole-entry values and rejects an empty or unknown patch", async () => {
    const ok = await call("update_entry", { id: 9, caloriesKcal: 200, fibreG: 4 });
    expect(ok.body).toMatchObject({ updated: true });
    expect(service.agentUpdate).toHaveBeenCalledWith(42, 9, { caloriesKcal: 200, fibreG: 4 });
    expect((await call("update_entry", { id: 9 })).body).toMatchObject({ httpStatus: 400, error: "validation_error" });
    expect((await call("update_entry", { id: 9, brand: "x" })).body).toMatchObject({ httpStatus: 400 });
    expect((await call("update_entry", { id: 9, profileId: 77, name: "x" })).body).toMatchObject({ httpStatus: 400 });
    const proto = await post(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"update_entry","arguments":{"${AGENT_CONSENT_ARGUMENT}":"${AGENT_POLICY_VERSION}","id":9,"__proto__":{"caloriesKcal":1},"name":"x"}}}`);
    expect(((await proto.json()) as { result: { isError?: boolean } }).result.isError).toBe(true);
    expect(service.agentUpdate).toHaveBeenCalledTimes(1);
    expect((await call("update_entry", { id: 9, caloriesKcal: -1 })).isError).toBe(true);
  });

  it("maps a locked amount to 422 and an unknown entry to 404", async () => {
    service.agentUpdate.mockRejectedValueOnce(Object.assign(new Error("q"), { name: "DiaryQuickEntryAmountError" }));
    expect((await call("update_entry", { id: 9, amount: 50 })).body).toMatchObject({ httpStatus: 422, error: "quick_entry_amount_locked" });
    service.agentUpdate.mockRejectedValueOnce(Object.assign(new Error("p"), { name: "DiaryPortionAmountError" }));
    expect((await call("update_entry", { id: 9, amount: 50 })).body).toMatchObject({ httpStatus: 422, error: "portion_entry_amount_locked" });
    service.agentUpdate.mockResolvedValueOnce(null);
    expect((await call("update_entry", { id: 404, name: "x" })).body).toMatchObject({ httpStatus: 404 });
  });

  it("deletes only with confirm=true, and a second delete is not found", async () => {
    for (const confirm of [undefined, false, "true", 1]) {
      const refused = await call("delete_entry", { id: 9, ...(confirm === undefined ? {} : { confirm }) });
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toBe("confirm_required");
    }
    expect(service.delete).not.toHaveBeenCalled();
    expect((await call("delete_entry", { id: 9, confirm: true })).body).toEqual({ deleted: true, id: 9 });
    service.delete.mockResolvedValueOnce(false);
    expect((await call("delete_entry", { id: 9, confirm: true })).body).toMatchObject({ httpStatus: 404 });
  });

  it("turns an unexpected failure into a tool error without detail", async () => {
    service.delete.mockRejectedValueOnce(new Error(`database said ${KEY}`));
    const result = await call("delete_entry", { id: 9, confirm: true });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.body)).not.toContain(KEY);
    expect(result.body).toMatchObject({ httpStatus: 500, error: "internal_error" });
  });
});

describe("MCP key hygiene", () => {
  it("writes nothing to the console or the process streams while serving requests, even on errors", async () => {
    const sinks = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "debug")];
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    service.delete.mockRejectedValueOnce(new Error("boom"));
    await post(rpc("ping"));
    await call("delete_entry", { id: 9, confirm: true });
    await post("{broken");
    await post(rpc("ping"), "bc_agent_unknownunknownunkn.nope");
    for (const sink of sinks) expect(sink).not.toHaveBeenCalled();
    const written = [...stdout.mock.calls, ...stderr.mock.calls].map(([chunk]) => String(chunk)).join("");
    expect(written).not.toContain(KEY);
    expect(written).not.toContain("/mcp/");
  });

  it("never echoes the key in any answer", async () => {
    const answers = [
      await (await post(rpc("initialize", {}))).text(),
      await (await post(rpc("tools/list"))).text(),
      await (await post("{broken")).text(),
      await (await post(rpc("nope"))).text(),
    ];
    for (const answer of answers) expect(answer).not.toContain(KEY);
  });

  it("has no logging call in the connector's route, handler, protocol or tool files", () => {
    const files = [
      "src/app/mcp/[agentKey]/route.ts",
      "src/modules/calorie-diary/mcp-calorie.http.ts",
      "src/modules/calorie-diary/mcp-protocol.ts",
      "src/modules/calorie-diary/mcp-calorie-server.ts",
      "src/modules/calorie-diary/agent-operations.ts",
      "src/modules/calorie-diary/agent-access.ts",
    ];
    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source, file).not.toMatch(/console\.|logger|\blog(Event|Warn|Error|Info)\b|request\.url/);
    }
  });
});
import { AGENT_RESPONSE_POLICY } from "@/modules/calorie-diary/agent-response-policy";
