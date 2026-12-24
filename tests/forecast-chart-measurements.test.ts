import { afterEach, describe, expect, it, vi } from "vitest";
import { loadInBodyFatAnchors } from "@/app/forecast/forecast-chart-measurements";

describe("loadInBodyFatAnchors", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the dated body-fat values of the reports", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ measurements: [
      { id: 7, measuredOn: "2026-08-23", bodyFatPercent: 22.1, weightKg: 80.8 },
    ] })));
    await expect(loadInBodyFatAnchors(new AbortController().signal))
      .resolves.toEqual([{ measuredOn: "2026-08-23", bodyFatPercent: 22.1 }]);
  });

  it("draws no model line when the reports cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    await expect(loadInBodyFatAnchors(new AbortController().signal)).resolves.toEqual([]);
  });

  it("preserves caller cancellation instead of treating it as a failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("Aborted", "AbortError"); }));
    await expect(loadInBodyFatAnchors(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  });
});
