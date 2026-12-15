import { describe, expect, it } from "vitest";
import { buildAgentPrompt } from "../src/app/calorie-diary/agent-prompt";

describe("agent prompt", () => {
  const prompt = buildAgentPrompt("https://example.test/", "bc_agent_abc.secret");

  it("carries the site address and the key, and no placeholder", () => {
    expect(prompt).toContain("БАЗОВА АДРЕСА: https://example.test\n");
    expect(prompt).toContain("ТВІЙ КЛЮЧ (збережи в пам'яті, у відповідях не показуй): bc_agent_abc.secret");
    expect(prompt).not.toContain("{{");
    expect(prompt).toContain("https://example.test/api/v1/agent/calorie-diary");
  });

  it("names every agent route, the required fibre field and the limits the API enforces", () => {
    for (const piece of [
      "POST /api/v1/agent/calorie-diary", "GET ...?from=", "GET /entries/{id}", "PATCH /entries/{id}",
      "DELETE /entries/{id}", "GET /norms", "Idempotency-Key", "fibreG", "fibre_required",
      "60 запитів на хвилину", "retry-after", "366 днів", "quick_entry_amount_locked", "portion_entry_amount_locked",
    ]) expect(prompt).toContain(piece);
  });

  it("keeps the key out of the shared instruction text", () => {
    expect(buildAgentPrompt("https://example.test", "K1").split("K1")).toHaveLength(2);
  });
});
