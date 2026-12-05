/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useSearchParams: () => new URLSearchParams("mode=none&date=2026-10-12"),
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props}>{children}</a> }));
vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "en" }) }));
vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav aria-label="App navigation" /> }));

import { ManualRetrospectiveClient } from "@/app/training/manual-retrospective/manual-retrospective-client";

describe("manual retrospective draft flow", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    nav.push.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        return Response.json({
          session: {
            id: 44,
            exercises: [{ sourceExerciseCatalogId: 3 }],
          },
        }, { status: 201 });
      }
      if (url.endsWith("/api/v1/training/programs")) return Response.json({ programs: [] });
      if (url.endsWith("/api/v1/training/exercises")) {
        return Response.json({ exercises: [{ id: 3, name: "Pull-up", stableKey: "pull_up" }] });
      }
      return Response.json({}, { status: 404 });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps date selection in the browser and abandons without a server write", async () => {
    const view = render(<ManualRetrospectiveClient />);
    await screen.findByLabelText("Training date");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("option", { name: "Pull-up" });
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    view.unmount();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toBe(false);
  });

  it("creates the session only with the first set and redirects to the normal editor", async () => {
    render(<ManualRetrospectiveClient />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByLabelText("Reps");
    fireEvent.change(screen.getByLabelText("Reps"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Save first set" }));

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/training/sessions/44/edit?returnTo=%2Fhistory&exercise=1"));
    const [url, init] = fetchMock.mock.calls.find(([, callInit]) => (callInit as RequestInit | undefined)?.method === "POST")!;
    expect(url).toBe("/api/v1/training/sessions/manual-retrospective");
    expect((init as RequestInit).headers).toHaveProperty("Idempotency-Key");
    const payload = JSON.parse(String((init as RequestInit).body));
    expect(payload).toMatchObject({
      programId: null,
      trainingLocalDate: "2026-10-12",
      catalogExerciseId: 3,
      firstSet: { reps: 8 },
    });
    expect(payload.firstSet).not.toHaveProperty("completedAt");
  });

  it("records a short-loop first set without an unknown nominal band value", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        return Response.json({ session: { id: 45, exercises: [{ sourceExerciseCatalogId: 6 }] } }, { status: 201 });
      }
      if (url.endsWith("/api/v1/training/programs")) return Response.json({ programs: [] });
      if (url.endsWith("/api/v1/training/exercises")) {
        return Response.json({ exercises: [{
          id: 6, name: "Відведення стегна стоячи з короткою еластичною петлею",
          stableKey: "standing_hip_abduction_short_loop_band",
        }] });
      }
      return Response.json({}, { status: 404 });
    });

    render(<ManualRetrospectiveClient />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByLabelText("Reps");
    const resistance = screen.getByLabelText("Band nominal resistance, kg (optional)");
    expect((resistance as HTMLInputElement).required).toBe(false);
    fireEvent.change(screen.getByLabelText("Reps"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save first set" }));

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/training/sessions/45/edit?returnTo=%2Fhistory&exercise=1"));
    const [, init] = fetchMock.mock.calls.find(([, callInit]) => (callInit as RequestInit | undefined)?.method === "POST")!;
    const payload = JSON.parse(String((init as RequestInit).body));
    expect(payload.firstSet).toMatchObject({ reps: 10, bandNominalResistanceKg: null });
  });
});
