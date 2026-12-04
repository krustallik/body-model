/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BodyMapB2IphoneQaHarness } from "@/components/body-map/b2-iphone-qa-harness";

const storageKey = "bodycast-b2-iphone-qa-run-v2";

describe("BodyMap iPhone QA workflow controls", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: () => "00000000-0000-4000-8000-000000000123" });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("shows one Ukrainian Start action and leaves the Body Map unmounted until it is pressed", () => {
    render(<BodyMapB2IphoneQaHarness />);

    expect(screen.getAllByRole("button", { name: "Почати тестування" })).toHaveLength(1);
    expect(screen.getByText(/перетягніть одним пальцем/)).toBeTruthy();
    expect(screen.queryByTestId("body-map-prototype")).toBeNull();
  });

  it("starts the automatic first-load workflow with one fresh cache key and no stop action", () => {
    render(<BodyMapB2IphoneQaHarness />);
    const confirm = vi.spyOn(window, "confirm");

    fireEvent.click(screen.getByRole("button", { name: "Почати тестування" }));

    const stored = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as {
      pending: { runId: string; mode: string; environment: Record<string, unknown> };
      completedRuns: unknown[];
    };
    expect(stored.pending).toMatchObject({
      runId: "00000000-0000-4000-8000-000000000123",
      qaCacheKey: "00000000000040008000000000000123",
      mode: "first-load",
      environment: { runOrder: 1, cachePolicy: "fresh-random-qaRun-key-then-same-url-repeat" },
    });
    expect(stored.completedRuns).toEqual([]);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Завершити/ })).toBeNull();
  });

  it("blocks concurrent starts and offers retry if session storage cannot be used", () => {
    render(<BodyMapB2IphoneQaHarness />);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });

    const start = screen.getByRole("button", { name: "Почати тестування" });
    fireEvent.click(start);
    fireEvent.click(start);

    expect(setItem).toHaveBeenCalledOnce();
    expect(screen.getByText(/Safari не дозволив зберегти стан тесту/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Почати знову" })).toBeTruthy();
  });

  it("resumes the automatic repeat-load stage without asking the user to clear cache", async () => {
    vi.useFakeTimers();
    vi.spyOn(window, "confirm");
    window.sessionStorage.setItem(storageKey, JSON.stringify({
      pending: { runId: "00000000-0000-4000-8000-000000000123", qaCacheKey: "00000000000040008000000000000123", mode: "repeat-load", startedAt: "2026-12-04T00:00:00.000Z", environment: { runOrder: 2 }, interactions: [], pageErrors: [] },
      completedRuns: [],
      qaCacheKey: "00000000000040008000000000000123",
    }));
    render(<BodyMapB2IphoneQaHarness />);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    expect(screen.getByText(/Повторний запуск: завантаження тієї самої версійованої анатомії/)).toBeTruthy();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("does not show a prefilled or implied physical device label before a run", () => {
    render(<BodyMapB2IphoneQaHarness />);
    expect(screen.queryByLabelText("Device label (self-reported)")).toBeNull();
  });
});
