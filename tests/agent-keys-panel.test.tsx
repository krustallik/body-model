/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentKeysPanel } from "@/app/calorie-diary/diary-agent-keys";

const TOKEN = "bc_agent_look.secretvalue";
const written: string[] = [];
let posts = 0;

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

beforeEach(() => {
  written.length = 0;
  posts = 0;
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts += 1;
      return respond({ key: { id: "k1", name: "ШІ-агент", createdAt: "2026-12-15T10:00:00Z", lastUsedAt: null, revokedAt: null, token: TOKEN } }, 201);
    }
    return respond({ keys: [] });
  }));
  vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, Promise<Blob>>) {} });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write: vi.fn(async (items: Array<{ items: Record<string, Promise<Blob>> }>) => { written.push(await (await items[0].items["text/plain"]).text()); }) },
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("AgentKeysPanel", () => {
  it("makes a key and copies the prompt with it, without showing the prompt or the key", async () => {
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain(TOKEN);
    expect(written[0]).toContain("fibre_required");
    expect(posts).toBe(1);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(document.body.textContent).not.toContain("Idempotency-Key");
  });

  it("copies the same key again instead of making another one", async () => {
    render(<AgentKeysPanel uk={false} />);
    const button = screen.getByRole("button", { name: "Copy prompt with key" });
    fireEvent.click(button);
    await waitFor(() => expect(written).toHaveLength(1));
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(written).toHaveLength(2));
    expect(posts).toBe(1);
    expect(written[1]).toBe(written[0]);
  });

  it("puts the text on the page when the browser refuses the clipboard, so the one-time key is not lost", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write: vi.fn(async () => { throw new Error("denied"); }) } });
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
    const box = await screen.findByLabelText("Промпт для агента") as HTMLTextAreaElement;
    expect(box.value).toContain(TOKEN);
    expect(screen.getByRole("alert").textContent).toContain("не дав скопіювати");
  });

  it("shows the server error and no prompt when the key cannot be made", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => init?.method === "POST" ? respond({ error: "nope" }, 500) : respond({ keys: [] })));
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
    await screen.findByRole("alert");
    expect(screen.queryByLabelText("Промпт для агента")).toBeNull();
  });

  it("copies the connector link with the same key, without showing it, for an app that adds an MCP server", async () => {
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати посилання конектора" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe(`${window.location.origin}/mcp/${TOKEN}`);
    expect(posts).toBe(1);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(document.body.textContent).not.toContain(TOKEN);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
    await waitFor(() => expect(written).toHaveLength(2));
    expect(written[1]).toContain(TOKEN);
    expect(posts).toBe(1);
  });

  it("copies the connector prompt without the key", async () => {
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт для конектора" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).not.toContain(TOKEN);
    expect(written[0]).toContain("РЕЖИМИ РОБОТИ");
    expect(posts).toBe(1);
  });

  it("explains both ways to connect, for an agent with code and for free Claude without code", () => {
    render(<AgentKeysPanel uk />);
    expect(document.body.textContent).toContain("Безкоштовний Claude без коду");
    expect(document.body.textContent).toContain("Додати користувацький конектор");
  });
});
