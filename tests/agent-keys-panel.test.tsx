/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentKeysPanel } from "@/app/calorie-diary/diary-agent-keys";

const TOKEN = "bc_agent_look.secretvalue";
const PASSWORD = "right-test-password";
const written: string[] = [];
let posts = 0;
let listed: Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; canCopy?: boolean }> = [];
const deletes: string[] = [];
const revealed: string[] = [];

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

beforeEach(() => {
  written.length = 0;
  posts = 0;
  listed = [];
  deletes.length = 0;
  revealed.length = 0;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/reveal")) {
      const { id, password } = JSON.parse(String(init?.body)) as { id: string; password: string };
      if (password !== PASSWORD) return respond({ error: "invalid_password", message: "The password is wrong; check it and try again." }, 400);
      revealed.push(id);
      return respond({ token: TOKEN });
    }
    if (init?.method === "DELETE") {
      const { id } = JSON.parse(String(init.body)) as { id: string };
      deletes.push(id);
      listed = listed.filter((key) => key.id !== id);
      return respond({ deleted: true });
    }
    if (init?.method === "POST") {
      posts += 1;
      return respond({ key: { id: "k1", name: "ШІ-агент", createdAt: "2026-12-15T10:00:00Z", lastUsedAt: null, revokedAt: null, token: TOKEN } }, 201);
    }
    return respond({ keys: listed });
  }));
  vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, Promise<Blob>>) {} });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: vi.fn(async (items: Array<{ items: Record<string, Promise<Blob>> }>) => {
        // A real browser hides why the text did not come and gives its own message.
        const blob = await items[0].items["text/plain"].catch(() => { throw new Error("Failed to execute 'write' on 'Clipboard'"); });
        written.push(await blob.text());
      }),
    },
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function enterPassword(value: string) {
  fireEvent.change(await screen.findByLabelText("Пароль"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Скопіювати ключ" }));
}

describe("AgentKeysPanel", () => {
  it("makes a key and copies the prompt with it, without showing the prompt or the key", async () => {
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain(TOKEN);
    expect(written[0]).toContain("Authorization: Bearer");
    expect(posts).toBe(1);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(screen.getByLabelText("Правила агента")).toHaveProperty("value", expect.stringContaining("/api/v1/agent/policy"));
  });

  it("offers Delete, not Revoke, and a deleted key disappears from the list", async () => {
    listed = [{ id: "k9", name: "Coach", createdAt: "2026-12-12T10:00:00Z", lastUsedAt: null, revokedAt: null }];
    vi.stubGlobal("confirm", vi.fn(() => true));
    render(<AgentKeysPanel uk />);
    expect(await screen.findByText("Coach")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Відкликати" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Видалити" }));
    await waitFor(() => expect(deletes).toEqual(["k9"]));
    await waitFor(() => expect(screen.queryByText("Coach")).toBeNull());
    expect(document.body.textContent).not.toContain("відкликано");
  });

  it("does not delete when the owner declines the confirmation", async () => {
    listed = [{ id: "k9", name: "Coach", createdAt: "2026-12-12T10:00:00Z", lastUsedAt: null, revokedAt: null }];
    vi.stubGlobal("confirm", vi.fn(() => false));
    render(<AgentKeysPanel uk />);
    await screen.findByText("Coach");
    fireEvent.click(screen.getByRole("button", { name: "Видалити" }));
    expect(deletes).toEqual([]);
    expect(screen.getByText("Coach")).toBeTruthy();
  });

  it("proposes a free name when the default is taken: names stay unique", async () => {
    listed = [{ id: "k9", name: "ШІ-агент", createdAt: "2026-12-12T10:00:00Z", lastUsedAt: null, revokedAt: null }];
    render(<AgentKeysPanel uk />);
    await waitFor(() => expect((screen.getByLabelText("Назва ключа") as HTMLInputElement).value).toBe("ШІ-агент 2"));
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
    expect(written[0]).toContain("РЕЖИМИ");
    // The connector prompt has no key, so pressing it never makes one.
    expect(posts).toBe(0);
  });

  it("copies the AI rules with no key, makes no key and sends no create request", async () => {
    render(<AgentKeysPanel uk />);
    fireEvent.click(screen.getByRole("button", { name: "Скопіювати правила для штучного інтелекту" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain("ПРАВИЛА ЗАПИСУ В ЩОДЕННИК BODYCAST");
    expect(written[0]).not.toContain(TOKEN);
    expect(written[0]).not.toContain("bc_agent_");
    expect(posts).toBe(0);
  });

  describe("when a key already exists", () => {
    const existing = { id: "k9", name: "Coach", createdAt: "2026-12-12T10:00:00Z", lastUsedAt: null, revokedAt: null };

    it("makes no key without asking: the first key is made automatically when none exists", async () => {
      render(<AgentKeysPanel uk />);
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
      await waitFor(() => expect(written).toHaveLength(1));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(posts).toBe(1);
    });

    it("asks before making another key, and says what happens to the old one", async () => {
      listed = [existing];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("Створити ще один ключ?");
      expect(dialog.textContent).toContain("Старий ключ");
      expect(dialog.textContent).toContain("доки ви його не видалите");
      expect(posts).toBe(0);
      expect(written).toHaveLength(0);
    });

    it("yes: makes the new key and copies the prompt with it", async () => {
      listed = [existing];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
      fireEvent.click(await screen.findByRole("button", { name: "Так, створити новий" }));
      await waitFor(() => expect(written).toHaveLength(1));
      expect(posts).toBe(1);
      expect(written[0]).toContain(TOKEN);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("no: copies only the prompt with a placeholder and makes no key", async () => {
      listed = [existing];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
      fireEvent.click(await screen.findByRole("button", { name: "Ні" }));
      await waitFor(() => expect(written).toHaveLength(1));
      expect(posts).toBe(0);
      expect(written[0]).toContain("збережений ключ");
      expect(written[0]).not.toContain(TOKEN);
      expect(await screen.findByText(/Промпт скопійовано без нового ключа/)).toBeTruthy();
    });

    it("the connector link asks too, and no does not copy a link without its key", async () => {
      listed = [existing];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати посилання конектора" }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("Створити ще один ключ?");
      fireEvent.click(screen.getByRole("button", { name: "Ні" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(posts).toBe(0);
      expect(written).toHaveLength(0);
    });

    it("no: with a sealed copy, copies the prompt with that key again and makes no key", async () => {
      listed = [{ ...existing, canCopy: true }];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт з ключем" }));
      expect((await screen.findByRole("dialog")).textContent).toContain("«Coach»");
      fireEvent.click(screen.getByRole("button", { name: "Ні" }));
      await enterPassword("wrong");
      expect(await screen.findByText("Пароль не підходить. Перевірте й повторіть.")).toBeTruthy();
      expect(revealed).toEqual([]);
      await enterPassword(PASSWORD);
      await waitFor(() => expect(written).toHaveLength(1));
      expect(revealed).toEqual(["k9"]);
      expect(written[0]).toContain(TOKEN);
      expect(posts).toBe(0);
    });

    it("no: with a sealed copy, copies the connector link with that key and makes no key", async () => {
      listed = [{ ...existing, canCopy: true }];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати посилання конектора" }));
      await screen.findByRole("dialog");
      fireEvent.click(screen.getByRole("button", { name: "Ні" }));
      await enterPassword(PASSWORD);
      await waitFor(() => expect(written).toHaveLength(1));
      expect(written[0]).toBe(`${window.location.origin}/mcp/${TOKEN}`);
      expect(posts).toBe(0);
    });

    it("the connector prompt never asks and never makes a key", async () => {
      listed = [existing];
      render(<AgentKeysPanel uk />);
      await screen.findByText("Coach");
      fireEvent.click(screen.getByRole("button", { name: "Скопіювати промпт для конектора" }));
      await waitFor(() => expect(written).toHaveLength(1));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(posts).toBe(0);
    });
  });

  it("explains both ways to connect, for an agent with code and for free Claude without code", () => {
    render(<AgentKeysPanel uk />);
    expect(document.body.textContent).toContain("Безкоштовний Claude без коду");
    expect(document.body.textContent).toContain("Додати користувацький конектор");
  });
});
