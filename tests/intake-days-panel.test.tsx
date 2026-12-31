// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IntakeDaysPanel } from "@/app/diagnostics/intake-days-panel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("days without food on the model status page", () => {
  it("lists the days and saves the picked note", async () => {
    const fetch = vi.fn(async (_path: string, init?: RequestInit) => Response.json(
      init?.method === "PUT" ? { level: "more" } : { days: [{ date: "2041-03-09", level: null }] },
    ));
    vi.stubGlobal("fetch", fetch);
    render(<IntakeDaysPanel uk intlLocale="uk-UA" />);
    const select = await screen.findByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("usual");
    fireEvent.change(select, { target: { value: "more" } });
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Збережено"));
    expect(select.value).toBe("more");
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toEqual({ date: "2041-03-09", level: "more" });
  });

  it("shows nothing when every day has food", async () => {
    const fetch = vi.fn(async () => Response.json({ days: [] }));
    vi.stubGlobal("fetch", fetch);
    const view = render(<IntakeDaysPanel uk intlLocale="uk-UA" />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(view.container.textContent).toBe("");
  });
});
