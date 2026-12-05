import { describe, expect, it } from "vitest";
import {
  buildBodyMapQaReport,
  classifyGlbCacheEvidence,
  sanitizeResourcePath,
  summarizeBodyMapUrl,
  summarizeFrameIntervals,
} from "../src/modules/body-map/b2-iphone-qa-report";

describe("B2 iPhone QA report helpers", () => {
  it("labels GLB cache evidence without treating missing transfer data as proof", () => {
    expect(classifyGlbCacheEvidence({ transferSize: 0, encodedBodySize: 120, decodedBodySize: 120 })).toBe("cache-reuse-likely");
    expect(classifyGlbCacheEvidence({ transferSize: 140, encodedBodySize: 120, decodedBodySize: 120 })).toBe("network-transfer-observed");
    expect(classifyGlbCacheEvidence({ transferSize: 0, encodedBodySize: 0, decodedBodySize: 0, deliveryType: "cache" })).toBe("cache-reported");
    expect(classifyGlbCacheEvidence({ transferSize: null, encodedBodySize: null, decodedBodySize: null })).toBe("unavailable");
  });

  it("summarizes only finite positive frame intervals", () => {
    expect(summarizeFrameIntervals([16, 20, Number.NaN, 0, 40])).toEqual({ sampleCount: 3, meanMs: 25.33, p50Ms: 20, p95Ms: 40, maxMs: 40 });
    expect(summarizeFrameIntervals([])).toEqual({ sampleCount: 0, meanMs: null, p50Ms: null, p95Ms: null, maxMs: null });
  });

  it("exports only pathname and canonical BodyMap URL state", () => {
    expect(summarizeBodyMapUrl("https://example.test/body-map?group=chest&view=back&token=secret&utm_source=private#fragment"))
      .toEqual({ pathname: "/body-map", groupId: "chest", anatomyId: null, view: "back", mode: "muscle", deep: false });
  });

  it("exports safe GLB paths with only a validated version query", () => {
    expect(sanitizeResourcePath("https://cdn.example.test/assets/body.glb?signature=secret#token"))
      .toBe("/assets/body.glb");
    expect(sanitizeResourcePath(`https://cdn.example.test/assets/body.glb?v=${"a".repeat(64)}&signature=secret#token`))
      .toBe(`/assets/body.glb?v=${"a".repeat(64)}`);
    expect(sanitizeResourcePath(`https://cdn.example.test/assets/body.glb?v=${"a".repeat(64)}&qaRun=${"b".repeat(32)}&signature=secret#token`))
      .toBe(`/assets/body.glb?v=${"a".repeat(64)}&qaRun=${"b".repeat(32)}`);
  });

  it("always includes GPU-memory and cache-evidence limitations in exported reports", () => {
    const report = buildBodyMapQaReport({ exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: " iPhone 14 Pro ", runs: [] });
    expect(report.targetDeviceLabel).toBe("iPhone 14 Pro");
    expect(report.limitations.join(" ")).toContain("cannot directly measure GPU memory in bytes");
    expect(report.limitations.join(" ")).toContain("a transfer does not prove a CDN cache miss");
    expect(report.limitations.join(" ")).toContain("CDN cache state");
    expect(report.limitations.join(" ")).toContain("do not establish physical iPhone gesture behavior");
    expect(report.limitations.join(" ")).toContain("correlate the random qaRun token with edge logs");
    expect(report.limitations.join(" ")).toContain("test-specific qaRun key generated before the first load");
    expect(report.limitations.join(" ")).toContain("Warm-cache validation for the large GLB requires a persistent browser profile");
    expect(report.schemaVersion).toBe(6);
    expect(report.loadedBuildIdentity).toBe("unverified");
    expect(report.cacheComparison.sameVersionedAssetPaths).toBeNull();
    expect("candidateSha" in report).toBe(false);
  });

  it("compares only identical lowercase SHA-256 versioned URLs with the same fresh QA cache key", () => {
    const run = (runId: string, mode: "first-load" | "repeat-load", resourcePath: string) => {
      const cacheEvidence = mode === "first-load" ? "network-transfer-observed" as const : "cache-reuse-likely" as const;
      const transferSize = mode === "first-load" ? 140 : 0;
      return {
        runId, mode, startedAt: "2026-12-04T00:00:00.000Z", finishedAt: "2026-12-04T00:01:00.000Z", captureComplete: true,
        cacheCondition: cacheEvidence, environment: {}, viewport: {},
        glbResources: [{ resourcePath, transferSize, encodedBodySize: 120, decodedBodySize: 120, cacheEvidence }],
        scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
        memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
      };
    };
    const hash = "a".repeat(64);
    const key = "b".repeat(32);
    const report = buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Safari", runs: [
        run("first", "first-load", `/body-map/model.glb?v=${hash}&qaRun=${key}`),
        run("repeat", "repeat-load", `/body-map/model.glb?v=${hash}&qaRun=${key}`),
      ],
    });
    expect(report.cacheComparison).toEqual({
      sameVersionedAssetPaths: true,
      matchingResourcePaths: [`/body-map/model.glb?v=${hash}&qaRun=${key}`],
      firstLoadEvidence: ["network-transfer-observed"],
      repeatLoadEvidence: ["cache-reuse-likely"],
      browserCachePolicy: "new-random-key-then-repeat-same-url-no-cache-reset",
      browserCacheOutcome: "browser-cache-reuse-observed",
      browserCacheAcceptance: "passed",
    });
    expect(report.runs.map((item) => item.cacheCondition)).toEqual(["network-transfer-observed", "cache-reuse-likely"]);
  });

  it("keeps missing browser cache timing inconclusive without failing the QA report", () => {
    const base = {
      startedAt: "2026-12-04T00:00:00.000Z", captureComplete: true, cacheCondition: "unavailable" as const,
      environment: {}, viewport: {}, scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
    };
    const path = `/body-map/model.glb?v=${"a".repeat(64)}&qaRun=${"b".repeat(32)}`;
    const report = buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Safari", runs: [
        { ...base, runId: "first", mode: "first-load", glbResources: [{ resourcePath: path, transferSize: null, encodedBodySize: null, decodedBodySize: null, cacheEvidence: "unavailable" }] },
        { ...base, runId: "repeat", mode: "repeat-load", glbResources: [{ resourcePath: path, transferSize: null, encodedBodySize: null, decodedBodySize: null, cacheEvidence: "unavailable" }] },
      ],
    });
    expect(report.cacheComparison.sameVersionedAssetPaths).toBe(true);
    expect(report.cacheComparison.browserCacheOutcome).toBe("unavailable");
    expect(report.cacheComparison.browserCacheAcceptance).toBe("unavailable");
    expect(report.cacheComparison.repeatLoadEvidence).toEqual(["unavailable"]);
  });

  it("blocks cold/warm acceptance when the first request reports a cache hit", () => {
    const path = `/body-map/model.glb?v=${"a".repeat(64)}&qaRun=${"b".repeat(32)}`;
    const makeRun = (runId: string, mode: "first-load" | "repeat-load") => ({
      runId, mode, startedAt: "2026-12-04T00:00:00.000Z", captureComplete: true,
      cacheCondition: "cache-reuse-likely" as const, environment: {}, viewport: {},
      glbResources: [{ resourcePath: path, transferSize: 0, encodedBodySize: 120, decodedBodySize: 120, cacheEvidence: "cache-reuse-likely" }],
      scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
    });
    const report = buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Playwright", runs: [
        makeRun("first", "first-load"), makeRun("repeat", "repeat-load"),
      ],
    });
    expect(report.cacheComparison.firstLoadEvidence).toEqual(["cache-reuse-likely"]);
    expect(report.cacheComparison.browserCacheOutcome).toBe("browser-cache-reuse-observed");
    expect(report.cacheComparison.browserCacheAcceptance).toBe("blocked");
  });

  it("rejects unversioned or uppercase-hash GLB paths as a version comparison", () => {
    const run = (runId: string, mode: "first-load" | "repeat-load", resourcePath: string) => ({
      runId, mode, startedAt: "2026-12-04T00:00:00.000Z", captureComplete: true, cacheCondition: "unavailable" as const,
      environment: {}, viewport: {}, glbResources: [{ resourcePath, transferSize: 1, encodedBodySize: 1, decodedBodySize: 1 }],
      scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
    });
    const reportFor = (path: string) => buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Safari", runs: [run("first", "first-load", path), run("repeat", "repeat-load", path)],
    });
    expect(reportFor("/body-map/model.glb").cacheComparison.sameVersionedAssetPaths).toBe(false);
    expect(reportFor(`/body-map/model.glb?v=${"A".repeat(64)}`).cacheComparison.sameVersionedAssetPaths).toBe(false);
  });

  it("reports a versioned resource mismatch instead of implying a paired comparison", () => {
    const base = {
      startedAt: "2026-12-04T00:00:00.000Z", captureComplete: true, cacheCondition: "network-transfer-observed" as const,
      environment: {}, viewport: {}, scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
    };
    const report = buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Safari", runs: [
        { ...base, runId: "first", mode: "first-load", glbResources: [{ resourcePath: `/model.glb?v=${"a".repeat(64)}&qaRun=${"c".repeat(32)}`, transferSize: 1, encodedBodySize: 1, decodedBodySize: 1, cacheEvidence: "network-transfer-observed" }] },
        { ...base, runId: "repeat", mode: "repeat-load", glbResources: [{ resourcePath: `/model.glb?v=${"b".repeat(64)}&qaRun=${"c".repeat(32)}`, transferSize: 1, encodedBodySize: 1, decodedBodySize: 1, cacheEvidence: "network-transfer-observed" }] },
      ],
    });
    expect(report.cacheComparison.sameVersionedAssetPaths).toBe(false);
    expect(report.cacheComparison.browserCacheAcceptance).toBe("unavailable");
    expect(report.cacheComparison.matchingResourcePaths).toEqual([]);
  });

  it("rejects a pair when only the test-specific qaRun URL token changes", () => {
    const hash = "a".repeat(64);
    const base = {
      startedAt: "2026-12-04T00:00:00.000Z", captureComplete: true, cacheCondition: "network-transfer-observed" as const,
      environment: {}, viewport: {}, scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
    };
    const makeRun = (runId: string, mode: "first-load" | "repeat-load", qaRun: string) => ({
      ...base, runId, mode,
      glbResources: [{
        resourcePath: `/body-map/model.glb?v=${hash}&qaRun=${qaRun}`, transferSize: mode === "first-load" ? 1024 : 0,
        encodedBodySize: 900, decodedBodySize: 900,
        cacheEvidence: mode === "first-load" ? "network-transfer-observed" : "cache-reuse-likely",
      }],
    });
    const report = buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Chromium", runs: [
        makeRun("first", "first-load", "b".repeat(32)),
        makeRun("repeat", "repeat-load", "c".repeat(32)),
      ],
    });
    expect(report.cacheComparison.sameVersionedAssetPaths).toBe(false);
    expect(report.cacheComparison.browserCacheOutcome).toBe("unavailable");
    expect(report.cacheComparison.browserCacheAcceptance).toBe("unavailable");
    expect(report.cacheComparison.matchingResourcePaths).toEqual([]);
  });

  it("blocks cache acceptance when the repeat request transferred the GLB again", () => {
    const path = `/body-map/model.glb?v=${"a".repeat(64)}&qaRun=${"b".repeat(32)}`;
    const base = {
      startedAt: "2026-12-04T00:00:00.000Z", captureComplete: true, cacheCondition: "network-transfer-observed" as const,
      environment: {}, viewport: {}, scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
      glbResources: [{ resourcePath: path, transferSize: 1024, encodedBodySize: 900, decodedBodySize: 900, cacheEvidence: "network-transfer-observed" }],
    };
    const report = buildBodyMapQaReport({
      exportedAt: "2026-12-04T00:00:00.000Z", targetDeviceLabel: "Playwright", runs: [
        { ...base, runId: "first", mode: "first-load" },
        { ...base, runId: "repeat", mode: "repeat-load" },
      ],
    });
    expect(report.cacheComparison.browserCacheOutcome).toBe("network-transfer-observed-on-repeat");
    expect(report.cacheComparison.browserCacheAcceptance).toBe("blocked");
  });
});
