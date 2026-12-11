/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { RecentHabitsCard } from "@/app/diagnostics/recent-habits-card";

const reply = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

describe("RecentHabitsCard", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows how many complete days feed the As lately mode", async () => {
    reply({ status: "ok", eligibleDays: 12, windowDays: 14, plan: {} });
    render(<RecentHabitsCard uk={false} />);
    await waitFor(() => expect(screen.getByText("12/14 complete days")).toBeTruthy());
    expect(screen.getByText(/That is enough/)).toBeTruthy();
  });

  it("explains what is missing when there are too few days", async () => {
    reply({ status: "insufficient", eligibleDays: 4, windowDays: 14 });
    render(<RecentHabitsCard uk />);
    await waitFor(() => expect(screen.getByText("4/14 повних днів")).toBeTruthy());
    expect(screen.getByText(/щонайменше 7 повних днів/)).toBeTruthy();
  });

  it("says so when the days cannot be read", async () => {
    reply({ error: "no_active_episode" }, 404);
    render(<RecentHabitsCard uk={false} />);
    await waitFor(() => expect(screen.getByText(/no active model, or your recent days could not be read/)).toBeTruthy());
  });
});
