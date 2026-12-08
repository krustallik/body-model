/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("returnTo=%2Ftraining"),
}));
vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "en", intlLocale: "en-US", setLocale: () => undefined }),
}));
vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav>nav</nav> }));

import { ProgramViewClient } from "@/app/training/program-view-client";

const PROGRAM = {
  id: 7,
  name: "Upper A",
  archivedAt: null,
  currentVersionId: 1,
  currentVersionNumber: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  exercises: [
    {
      id: 2, catalogId: 5, catalogName: "Bench press", order: 1, plannedSets: 4,
      plannedRepsMin: 6, plannedRepsMax: 8, plannedRir: 2, resistanceType: "barbell",
    },
    {
      id: 1, catalogId: 6, catalogName: "Pull up", order: 0, plannedSets: 3,
      plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, resistanceType: "bodyweight",
    },
  ],
};

describe("Training program read-only view", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the program in order without any editing controls", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ program: PROGRAM })));

    render(<ProgramViewClient programId={7} />);

    expect(await screen.findByRole("heading", { name: "Upper A" })).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Pull up"),
      expect.stringContaining("Bench press"),
    ]);
    expect(screen.getByText("6–8")).toBeTruthy();
    // "Pull up" has no reps range and no target RIR, so both show the unset label.
    expect(screen.getAllByText("not set")).toHaveLength(2);

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByRole("button", { name: /Save|Archive|Remove|Choose exercise/ })).toBeNull();
  });

  it("shows an error and makes no request when the id is invalid", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramViewClient programId={null} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the API error message when the program cannot be loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "not_found", message: "Program not found." }, { status: 404 })));

    render(<ProgramViewClient programId={999} />);

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Program not found."));
  });
});
