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
    for (const piece of ["РЕЖИМИ", "А) MCP-конектор BodyCast", "Б) HTTP API", "В) Якщо немає ні інструментів", "Дотримуйся правил запису нижче"]) {
      expect(prompt).toContain(piece);
    }
    expect(prompt).not.toContain("/api/v1/agent/");
    expect(prompt).toContain("Перед записом покажи користувачеві план і дочекайся його явного «так».");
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

  it("explains independent judgment, food, sizes, units and errors", () => {
    for (const piece of ["Один запис = один продукт", "Розмір належить конкретному продукту", "ml — лише", "не покладайся на сервер", "Читай message кожної помилки", "combined_items", "size_word", "too_long", "name_not_specific", "unit_mismatch", "unit_needs_portion", "portion_required", "portion_not_found", "product_not_found", "consistency", "idempotency_key_payload_mismatch", "idempotency_key_required", "internal_error", "quick_entry_amount_locked", "portion_entry_amount_locked"]) expect(rules).toContain(piece);
  });

  it("sets language-based names, automatic matching and creation, exact package labels, and user-facing replies", () => {
    for (const piece of [
      "шукай продукти запитами українською", "за nameUa", "будь-яка назва продукту (name)",
      "Не показуй результати користувачеві, не пропонуй вибір і не питай, чи створити продукт",
      "не більш як на 10 %", "не більш як на 1 г", "включно з клітковиною",
      "автоматично створи точніший продукт", "Не записуй невідоме значення",
      "скопіюй надруковані назву й бренд точно", "без перекладу, перефразування чи скорочення",
      "покажи план", "явного «так»", "Не показуй результати пошуку, стани чи ідентифікатори",
      "У плані та підтвердженні називай лише продукт, який буде або вже записаний",
      "Не видаляй і не змінюй старі записи, якщо користувач цього не просив",
      "ОДНЕ коротке питання лише про запис",
    ]) expect(rules).toContain(piece);
    expect(rules).not.toContain("Вибери підходящий продукт");
    expect(rules).not.toContain("Якщо в 10 немає потрібного");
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
