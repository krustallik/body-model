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

  it("exports GLB paths without query strings, fragments, or origin", () => {
    expect(sanitizeResourcePath("https://cdn.example.test/assets/body.glb?signature=secret#token"))
      .toBe("/assets/body.glb");
  });

  it("always includes GPU-memory and cache-evidence limitations in exported reports", () => {
    const report = buildBodyMapQaReport({ exportedAt: "2026-12-04T00:00:00.000Z", candidateSha: "  abc123  ", targetDeviceLabel: " iPhone 14 Pro ", runs: [] });
    expect(report.candidateSha).toBe("abc123");
    expect(report.targetDeviceLabel).toBe("iPhone 14 Pro");
    expect(report.limitations.join(" ")).toContain("cannot directly measure GPU memory in bytes");
    expect(report.limitations.join(" ")).toContain("not proof of a CDN cache hit");
  });
});
