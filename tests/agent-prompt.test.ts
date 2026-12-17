import { describe, expect, it } from "vitest";
import { buildAgentPrompt, buildAgentRules, buildConnectorUrl } from "../src/app/calorie-diary/agent-prompt";

const KEY = "bc_agent_abc.secret";

describe("agent connection prompt", () => {
  const prompt = buildAgentPrompt("https://example.test/", KEY);

  it("carries the site address and the key, and no placeholder", () => {
    expect(prompt).toContain("Базова адреса: https://example.test.");
    expect(prompt).toContain(`КЛЮЧ ДЛЯ РЕЖИМУ Б: ${KEY}`);
    expect(prompt).not.toContain("{{");
  });

  it("names the three modes and points to the rules button, and holds no endpoint list", () => {
    for (const piece of ["РЕЖИМИ", "А) MCP-конектор BodyCast", "Б) HTTP API", "В) Якщо немає ні інструментів", "Скопіювати правила для штучного інтелекту"]) {
      expect(prompt).toContain(piece);
    }
    expect(prompt).not.toContain("/api/v1/agent/");
    expect(prompt).not.toContain("ПРАВИЛА ЗАПИСУ");
  });

  it("keeps the key out of the shared instruction text", () => {
    expect(buildAgentPrompt("https://example.test", "K1").split("K1")).toHaveLength(2);
  });

  it("makes a keyless prompt for the connector: no key, no placeholder, still the MCP mode", () => {
    const keyless = buildAgentPrompt("https://example.test", null);
    expect(keyless).not.toContain("{{");
    expect(keyless).not.toContain("КЛЮЧ ДЛЯ РЕЖИМУ Б");
    expect(keyless).toContain("КЛЮЧА в цьому повідомленні немає");
    expect(keyless).toContain("get_norms, read_diary");
  });

  it("builds the connector URL from the site address and the key", () => {
    expect(buildConnectorUrl("https://example.test/", KEY)).toBe("https://example.test/mcp/bc_agent_abc.secret");
  });
});

describe("agent rules", () => {
  const rules = buildAgentRules();

  it("splits several foods into separate entries without a key", () => {
    expect(rules).toContain("запиши кожен окремим записом зі своєю назвою та кількістю");
    expect(rules).toContain("Ківі ×3 і банан — це два окремі записи: «Ківі», 3 шт; «Банан», 1 шт (порція «великий»)");
    expect(rules).toContain("Не пиши одну назву з кількома стравами");
    expect(rules).not.toContain("bc_agent_");
  });

  it("puts size in the portion and keeps the food name alone", () => {
    expect(rules).toContain("Назва — це продукт, розмір — назва порції; одна штука — це 1 шт цієї порції");
    expect(rules).toContain("Розмір, стан і кількість не входять до назви");
    expect(rules).toContain('"label": "розмір M"');
    expect(rules).not.toContain('"label": "1 шт, розмір M"');
    expect(rules).not.toContain("bc_agent_");
  });

  it("has the approved sections and names every endpoint by its real path", () => {
    for (const piece of [
      "ПРАВИЛА ЗАПИСУ В ЩОДЕННИК BODYCAST", "ЯК ПРАЦЮЄШ", "ТОЧНІСТЬ НАЗВ", "ENDPOINT-И", "ПОМИЛКИ",
      "POST /api/v1/agent/food-catalog/search", "POST /api/v1/agent/calorie-diary/batch",
      "GET /api/v1/agent/calorie-diary?from=", "POST /api/v1/agent/calorie-diary —",
      "GET /api/v1/agent/calorie-diary/entries/{id}", "PATCH /api/v1/agent/calorie-diary/entries/{id}",
      "DELETE /api/v1/agent/calorie-diary/entries/{id}", "GET /api/v1/agent/calorie-diary/norms",
      "Idempotency-Key", "fibre_required", "retry-after", "422",
    ]) {
      expect(rules).toContain(piece);
    }
  });

  it("holds no key, no address and no connection secret", () => {
    expect(rules).not.toContain("{{");
    expect(rules).not.toContain("bc_agent_");
    expect(rules).not.toContain("https://");
  });

  it("does not name the old norms path, which the server does not serve", () => {
    expect(rules).not.toContain("/api/v1/agent/norms");
  });
});
