import { describe, expect, it } from "vitest";
import { buildAgentPrompt, buildAgentRules, buildConnectorUrl } from "../src/app/calorie-diary/agent-prompt";

const KEY = "bc_agent_abc.secret";

describe("agent connection prompt", () => {
  it("includes the connection and current rules without leaking the key into shared rules", () => {
    const prompt = buildAgentPrompt("https://example.test/", KEY);
    expect(prompt).toContain("Базова адреса: https://example.test.");
    expect(prompt.split(KEY)).toHaveLength(2);
    expect(prompt).toContain(buildAgentRules());
    expect(prompt).not.toContain("{{");
    expect(buildAgentRules()).not.toContain(KEY);
    expect(buildAgentRules()).not.toContain("https://");
  });
  it("supports the keyless connector and all three connection modes", () => {
    const prompt = buildAgentPrompt("https://example.test", null);
    for (const text of ["А) MCP-конектор BodyCast", "Б) HTTP API", "В) Якщо немає ні інструментів", "КЛЮЧА в цьому повідомленні немає"]) expect(prompt).toContain(text);
    expect(prompt).not.toContain("КЛЮЧ ДЛЯ РЕЖИМУ Б");
    expect(buildConnectorUrl("https://example.test/", KEY)).toBe("https://example.test/mcp/" + KEY);
  });
});

describe("agent rules", () => {
  const rules = buildAgentRules();
  it("requires independent decisions, language-aware names and exact package labels", () => {
    for (const text of ["nameUa", "будь-якому з цих полів", "labelSource", "Бренд передавай окремо", "Нуль є відомим", "null означає невідоме", "інтернеті", "quickReason", "unidentified_dish"]) expect(rules).toContain(text);
  });
  it("covers portions, shared data safety, multi-day writes and plain-language responses", () => {
    for (const text of ["Для яйця", "expectedVersion", "Видаляти порції чи продукти заборонено", "записуй одразу", "різних дат", "без кодів", "10%", "1 г", "15%"]) expect(rules).toContain(text);
  });
  it("names the live endpoints and policy handshake", () => {
    for (const text of ["/api/v1/agent/policy", "get_agent_policy", "accept_agent_policy", "/api/v1/agent/food-catalog/search", "/api/v1/agent/food-catalog/products/{id}", "/api/v1/agent/calorie-diary/batch", "/api/v1/agent/calorie-diary/entries/{id}", "/api/v1/agent/calorie-diary/norms", "Idempotency-Key"]) expect(rules).toContain(text);
    expect(rules).not.toContain("/api/v1/agent/norms");
  });
  it("prefers relative dates in the conversation language", () => {
    for (const word of ["сьогодні", "вчора", "позавчора", "завтра", "післязавтра", "YYYY-MM-DD"]) expect(rules).toContain(word);
  });
});
