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
    expect(report.limitations.join(" ")).toContain("called cold only when Resource Timing observes network transfer");
    expect(report.limitations.join(" ")).toContain("CDN cache state");
    expect(report.limitations.join(" ")).toContain("do not establish physical iPhone gesture behavior");
    expect(report.schemaVersion).toBe(5);
    expect(report.loadedBuildIdentity).toBe("unverified");
    expect(report.cacheComparison.sameVersionedAssetPaths).toBeNull();
    expect("candidateSha" in report).toBe(false);
  });

  it("compares only identical lowercase SHA-256 versioned URLs with the same fresh QA cache key", () => {
    const run = (runId: string, mode: "first-load" | "repeat-load", resourcePath: string) => ({
      runId, mode, startedAt: "2026-12-04T00:00:00.000Z", finishedAt: "2026-12-04T00:01:00.000Z", captureComplete: true,
      cacheCondition: mode === "first-load" ? "network-transfer-observed" as const : "cache-reuse-likely" as const, environment: {}, viewport: {},
      glbResources: [{ resourcePath, transferSize: 0, encodedBodySize: 120, decodedBodySize: 120, cacheEvidence: "cache-reuse-likely" }],
      scene: {}, frameMetrics: {}, browserAnimationFrameCadence: {}, interactions: [], pageErrors: [],
      memory: { javascriptHeapBytes: null, gpuMemoryBytes: null, note: "unavailable" },
    });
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
      firstLoadEvidence: ["cache-reuse-likely"],
      repeatLoadEvidence: ["cache-reuse-likely"],
      browserCachePolicy: "fresh-qa-key-reused-for-pair",
    });
    expect(report.runs.map((item) => item.cacheCondition)).toEqual(["network-transfer-observed", "cache-reuse-likely"]);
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
    expect(report.cacheComparison.matchingResourcePaths).toEqual([]);
  });
});
