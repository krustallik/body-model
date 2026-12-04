/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BodyMapB2IphoneQaHarness } from "@/components/body-map/b2-iphone-qa-harness";

const storageKey = "bodycast-b2-iphone-qa-run-v2";

describe("BodyMap iPhone QA workflow controls", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: () => "qa-run-123" });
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

  it("requires a truthful cache-process confirmation and stores a first-load workflow without a reload", () => {
    render(<BodyMapB2IphoneQaHarness />);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    fireEvent.click(screen.getByRole("button", { name: "Почати тестування" }));

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toContain("Кеш Safari сторінка очистити не може");
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Почати тестування" }));
    const stored = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as {
      pending: { runId: string; mode: string; environment: Record<string, unknown> };
      completedRuns: unknown[];
    };
    expect(stored.pending).toMatchObject({ runId: "qa-run-123", mode: "first-load", environment: { runOrder: 1 } });
    expect(stored.completedRuns).toEqual([]);
    expect(screen.getByRole("button", { name: "Завершити запуск" })).toBeTruthy();
  });

  it("blocks concurrent starts and offers retry if session storage cannot be used", () => {
    render(<BodyMapB2IphoneQaHarness />);
    vi.spyOn(window, "confirm").mockReturnValue(true);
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
      pending: { runId: "qa-run-123", mode: "repeat-load", startedAt: "2026-12-04T00:00:00.000Z", environment: { runOrder: 2 }, interactions: [], pageErrors: [] },
      completedRuns: [],
    }));
    render(<BodyMapB2IphoneQaHarness />);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    expect(screen.getByText("Повторний запуск: завантаження тієї самої версійованої анатомії.")).toBeTruthy();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("does not show a prefilled or implied physical device label before a run", () => {
    render(<BodyMapB2IphoneQaHarness />);
    expect(screen.queryByLabelText("Device label (self-reported)")).toBeNull();
  });
});
