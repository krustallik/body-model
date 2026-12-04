/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BodyMapB2IphoneQaHarness } from "@/components/body-map/b2-iphone-qa-harness";

const storageKey = "bodycast-b2-iphone-qa-run-v2";
let frameCallbacks: FrameRequestCallback[] = [];

function armedRun() {
  return {
    runId: "run-1",
    mode: "repeat-load",
    startedAt: "2026-12-04T00:00:00.000Z",
    environment: { cacheClearingSelfAttested: false },
    interactions: [],
    pageErrors: [],
  };
}

function pointerEvent(type: string, values: Record<string, unknown> = {}) {
  const event = new Event(type, { bubbles: true });
  for (const [key, value] of Object.entries({ pointerId: 7, pointerType: "touch", clientX: 120, clientY: 240, ...values })) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

function renderHarness({ sceneRootUuid = "scene-1", performanceText = "{\"fps\":60}" } = {}) {
  return render(<>
    <main data-testid="body-map-prototype">
      <section data-testid="glb-viewport" data-scene-root-uuid={sceneRootUuid} data-scene-mesh-count="376" data-renderer-available="true" data-focus-ready="true">
        <canvas data-testid="mesh-canvas" />
      </section>
      <output data-testid="runtime-performance">{performanceText}</output>
    </main>
    <BodyMapB2IphoneQaHarness />
  </>);
}

describe("BodyMap iPhone QA harness", () => {
  beforeEach(() => {
    frameCallbacks = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T12:00:00.000Z"));
    window.sessionStorage.clear();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { name: "https://cdn.example.test/body/model.glb?signature=secret#fragment", initiatorType: "fetch", startTime: 10, duration: 20, responseEnd: 30, transferSize: 0, encodedBodySize: 500, decodedBodySize: 500 } as PerformanceResourceTiming,
      { name: "https://cdn.example.test/body/other.js", initiatorType: "script", startTime: 12, duration: 4, responseEnd: 16, transferSize: 5, encodedBodySize: 5, decodedBodySize: 5 } as PerformanceResourceTiming,
    ]);
  window.sessionStorage.setItem(storageKey, JSON.stringify({ pending: armedRun(), completedRuns: [] }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it("captures renderer state, interactions, context loss and sanitized resources, then exports the report", async () => {
    renderHarness();
    await act(async () => { vi.advanceTimersByTime(0); vi.advanceTimersByTime(0); });

    expect(screen.getByRole("button", { name: "Завершити запуск" })).toBeTruthy();

    const firstFrame = frameCallbacks.shift();
    act(() => { firstFrame?.(100); });
    const secondFrame = frameCallbacks.shift();
    act(() => { secondFrame?.(116); });

    window.dispatchEvent(new ErrorEvent("error", { message: "synthetic page error", error: new Error("synthetic page error") }));
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("synthetic rejected promise") }));
    const failedImage = document.createElement("img");
    document.body.append(failedImage);
    failedImage.dispatchEvent(new Event("error", { bubbles: true }));
    failedImage.remove();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    window.dispatchEvent(new Event("resize"));

    const canvas = screen.getByTestId("mesh-canvas");
    const unmappedChild = document.createElement("span");
    canvas.append(unmappedChild);
    await act(async () => {
      unmappedChild.dispatchEvent(pointerEvent("pointerdown"));
      unmappedChild.dispatchEvent(pointerEvent("pointerup", { clientX: 122, clientY: 244 }));
      canvas.dispatchEvent(pointerEvent("pointerdown", { pointerId: 8 }));
      canvas.dispatchEvent(pointerEvent("pointercancel", { pointerId: 8 }));
      canvas.dispatchEvent(new Event("webglcontextlost", { bubbles: true }));
      vi.advanceTimersByTime(400);
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      window.dispatchEvent(new Event("bodycast-b2-finish-capture"));
    });

    expect(screen.getByText(/Обидва запуски завершено/)).toBeTruthy();
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
    expect(screen.getByRole("button", { name: "Завантажити звіт JSON" })).toBeTruthy();

    let exportedJson = "";
    class CaptureBlob {
      constructor(parts: BlobPart[]) { exportedJson = String(parts[0] ?? ""); }
    }
    vi.stubGlobal("Blob", CaptureBlob);
    const createUrl = vi.fn(() => "blob:qa-report");
    const revokeUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createUrl });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeUrl });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Завантажити звіт JSON" })); });

    expect(createUrl).toHaveBeenCalledOnce();
    expect(anchorClick).toHaveBeenCalledOnce();
    expect(exportedJson).toContain("synthetic page error");
    expect(exportedJson).toContain("resourcePath");
    expect(exportedJson).not.toContain('"candidateSha"');
    expect(exportedJson).not.toContain("signature=secret");
    expect(screen.getByText(/Звіт JSON завантажено/)).toBeTruthy();
    expect(exportedJson).toContain('"gestureCompleted": false');
    expect(JSON.parse(exportedJson).runs[0].scene.webglContextLossEvents).toBe(1);
    expect(JSON.parse(exportedJson).runs[0].interactions[0].target).toBe("canvas[data-testid=mesh-canvas]");
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(revokeUrl).toHaveBeenCalledWith("blob:qa-report");
  });

  it("does not mount or preload the Body Map before Start", async () => {
    window.sessionStorage.removeItem(storageKey);
    render(<BodyMapB2IphoneQaHarness />);
    expect(screen.getByRole("button", { name: "Почати тестування" })).toBeTruthy();
    expect(screen.queryByTestId("body-map-prototype")).toBeNull();
  });

  it("does not start capture when no run is armed", () => {
    window.sessionStorage.removeItem(storageKey);
    renderHarness();
    expect(screen.queryByText(/Повторний запуск/)).toBeNull();
    expect(screen.getByRole("button", { name: "Почати тестування" })).toBeTruthy();
  });

  it("captures a scene that becomes ready later and completes at the protocol timeout", async () => {
    class FakePerformanceObserver {
      constructor(private readonly callback: (list: { getEntries: () => Array<{ startTime: number; duration: number }> }) => void) {}
      observe() { this.callback({ getEntries: () => [{ startTime: 20, duration: 35 }] }); }
      disconnect() {}
    }
    vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
    Object.defineProperty(window, "visualViewport", { configurable: true, value: {
      width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    Object.defineProperty(screen, "orientation", { configurable: true, value: { type: "portrait-primary" } });
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{
      name: "https://cdn.example.test/body/model.glb?signature=secret",
      initiatorType: "fetch", startTime: 10, duration: 20, responseEnd: 30,
      transferSize: Number.NaN, encodedBodySize: Number.NaN, decodedBodySize: Number.NaN,
    } as PerformanceResourceTiming]);

    renderHarness({ sceneRootUuid: "loading", performanceText: "{transient" });
    await act(async () => { vi.advanceTimersByTime(0); vi.advanceTimersByTime(0); });
    expect(screen.getByRole("button", { name: "Завершити запуск" })).toBeTruthy();
    const viewport = screen.getByTestId("glb-viewport");
    viewport.dataset.sceneRootUuid = "scene-ready";
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText(/Обидва запуски завершено/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Завантажити звіт JSON" })).toBeTruthy();
  });

  it("keeps asset-loaded scenes usable while a post-selection camera focus is still settling", async () => {
    renderHarness({ sceneRootUuid: "scene-loaded" });
    const viewport = screen.getByTestId("glb-viewport");
    viewport.dataset.focusReady = "false";
    await act(async () => { vi.advanceTimersByTime(0); vi.advanceTimersByTime(0); });
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText(/Обидва запуски завершено/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Завантажити звіт JSON" })).toBeTruthy();
  });

  it("shows a timeout error and a retry when the 3D scene never loads", async () => {
    renderHarness({ sceneRootUuid: "loading" });
    await act(async () => { vi.advanceTimersByTime(0); vi.advanceTimersByTime(0); });
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText(/Сцена не стала готовою/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Почати знову" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Завантажити звіт JSON" })).toBeTruthy();
  });
});
