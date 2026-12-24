/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useResendWhenOnline, waitingSetMessage } from "@/app/training/use-resend-when-online";

const setOnline = (value: boolean) => Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => value });

beforeEach(() => { vi.useFakeTimers(); setOnline(true); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("useResendWhenOnline", () => {
  it("sends at once when the connection returns, and not while there is none", () => {
    setOnline(false);
    const resend = vi.fn();
    renderHook(() => useResendWhenOnline("op-1", resend));
    vi.advanceTimersByTime(120_000);
    expect(resend).not.toHaveBeenCalled();
    setOnline(true);
    window.dispatchEvent(new Event("online"));
    expect(resend).toHaveBeenCalledOnce();
  });

  it("repeats with growing pauses while the entry waits and stops when it is recorded", () => {
    const resend = vi.fn();
    const { rerender } = renderHook(({ id }: { id: string | null }) => useResendWhenOnline(id, resend), { initialProps: { id: "op-1" as string | null } });
    vi.advanceTimersByTime(3_000);
    expect(resend).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_999);
    expect(resend).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(resend).toHaveBeenCalledTimes(2);
    rerender({ id: null });
    vi.advanceTimersByTime(600_000);
    window.dispatchEvent(new Event("online"));
    expect(resend).toHaveBeenCalledTimes(2);
  });

  it("calls the newest function", () => {
    const old = vi.fn();
    const fresh = vi.fn();
    const { rerender } = renderHook(({ resend }) => useResendWhenOnline("op-1", resend), { initialProps: { resend: old } });
    rerender({ resend: fresh });
    window.dispatchEvent(new Event("online"));
    expect(old).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledOnce();
  });

  it("tells the person why the set waits", () => {
    setOnline(false);
    expect(waitingSetMessage(true)).toContain("Немає інтернету");
    setOnline(true);
    expect(waitingSetMessage(true)).toContain("не підтвердив");
  });
});
