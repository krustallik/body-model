import { describe, expect, it } from "vitest";
import { classifyB2BrowserErrors, classifyB2VisibleRender } from "../scripts/body-map/b2-iphone-render-classifier.mjs";

describe("B2 screenshot render classification", () => {
  it("classifies a measurable black WebKit canvas as blank", () => {
    expect(classifyB2VisibleRender({ available: true, visiblePixelRatio: 0.0024, distinctSampledColors: 17 })).toBe("blank");
  });

  it("keeps missing screenshot evidence unavailable", () => {
    expect(classifyB2VisibleRender({ available: false, reason: "canvas screenshot unavailable" })).toBe("unavailable");
    expect(classifyB2VisibleRender(null)).toBe("unavailable");
  });

  it("classifies a rendered model only when visible pixels and color variation are present", () => {
    expect(classifyB2VisibleRender({ available: true, visiblePixelRatio: 0.0667, distinctSampledColors: 180 })).toBe("visible");
  });
});

describe("B2 browser error classification", () => {
  it("classifies synthetic pointer-capture errors, mocked analytics 401s, and canceled analytics requests as expected", () => {
    const result = classifyB2BrowserErrors({
      page: ["The object can not be found here."],
      console: ["Failed to load resource: 401 (Unauthorized)"],
      failedRequests: [{ url: "http://localhost/api/v1/training/body-map/analytics?months=1", error: "Load request cancelled" }],
      badResponses: [{ url: "http://localhost/api/v1/training/body-map/analytics?months=1", status: 401 }],
    }, 0, 1);
    expect(result.expected.syntheticTouchPointerCaptureErrorSource).toContain("QA-injected untrusted touch PointerEvents");
    expect(result.expected.syntheticTouchPointerCapturePageErrors).toHaveLength(1);
    expect(result.expected.mockedAnalyticsUnauthorizedResponses).toHaveLength(1);
    expect(result.expected.navigationCancelledAnalyticsRequests).toHaveLength(1);
    expect(result.unexpectedCount).toBe(0);
  });

  it("keeps errors outside the explicit test allowances unexpected", () => {
    const result = classifyB2BrowserErrors({
      page: ["Unexpected runtime error", "The object can not be found here."],
      console: ["Failed to load resource: 401 (Unauthorized)", "Unexpected console error"],
      failedRequests: [{ url: "http://localhost/api/data", error: "net::ERR_FAILED" }],
      badResponses: [{ url: "http://localhost/api/data", status: 500 }],
    }, 1, 2);
    expect(result.expected.syntheticTouchPointerCapturePageErrors).toHaveLength(1);
    expect(result.unexpectedCount).toBe(5);
  });
});
