import { beforeEach, expect, it, vi } from "vitest";
import { authorizeAgent } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { searchAgentCatalog } from "@/modules/food-catalog/agent-food-search";
import { POST } from "@/app/api/v1/agent/food-catalog/search/route";
import { AGENT_RESPONSE_POLICY } from "@/modules/calorie-diary/agent-response-policy";
vi.mock("@/app/api/v1/agent/calorie-diary/agent-http", async (original) => ({ ...await original<typeof import("@/app/api/v1/agent/calorie-diary/agent-http")>(), authorizeAgent: vi.fn() }));
vi.mock("@/modules/calorie-diary/calorie-agent-keys", () => ({ resolveCalorieAgentKey: vi.fn() }));
vi.mock("@/modules/food-catalog/food-catalog.service", () => ({ foodCatalogService: { search: vi.fn() } }));
vi.mock("@/modules/food-catalog/agent-food-search", async (original) => ({ ...await original<typeof import("@/modules/food-catalog/agent-food-search")>(), searchAgentCatalog: vi.fn() }));
const request = (body: unknown) => new Request("http://localhost/api/v1/agent/food-catalog/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => vi.clearAllMocks());
it("authenticates before searching", async () => {
  vi.mocked(authorizeAgent).mockResolvedValue(new Response(null, { status: 401 }));
  expect((await POST(request({ queries: ["milk"] }))).status).toBe(401);
  expect(searchAgentCatalog).not.toHaveBeenCalled();
});
it("validates the body", async () => {
  vi.mocked(authorizeAgent).mockResolvedValue({ profileId: 1 } as Awaited<ReturnType<typeof authorizeAgent>>);
  expect((await POST(request({ queries: [] }))).status).toBe(400);
  expect(searchAgentCatalog).not.toHaveBeenCalled();
});
it("returns search results", async () => {
  vi.mocked(authorizeAgent).mockResolvedValue({ profileId: 1 } as Awaited<ReturnType<typeof authorizeAgent>>);
  vi.mocked(searchAgentCatalog).mockResolvedValue([{ query: "milk", products: [] }]);
  const response = await POST(request({ queries: ["milk"] }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ results: [{ query: "milk", products: [] }], agentPolicy: AGENT_RESPONSE_POLICY });
});
