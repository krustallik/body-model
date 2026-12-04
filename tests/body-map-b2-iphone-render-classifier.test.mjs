import { describe, expect, it } from "vitest";
import { classifyB2BrowserErrors, classifyB2DynamicResize, classifyB2VisibleRender } from "../scripts/body-map/b2-iphone-render-classifier.mjs";

describe("B2 screenshot render classification", () => {
  const compositorCapture = "page-compositor-clip-after-two-animation-frames";

  it("classifies a measurable black WebKit canvas as blank", () => {
    expect(classifyB2VisibleRender({ available: true, compositorCaptureReliable: true, captureMethod: compositorCapture, visiblePixelRatio: 0.0364, highContrastPixelRatio: 0, distinctSampledColors: 75 })).toBe("blank");
  });

  it("keeps missing screenshot evidence unavailable", () => {
    expect(classifyB2VisibleRender({ available: false, reason: "canvas screenshot unavailable" })).toBe("unavailable");
    expect(classifyB2VisibleRender(null)).toBe("unavailable");
  });

  it("classifies a rendered model only when visible pixels and color variation are present", () => {
    expect(classifyB2VisibleRender({ available: true, compositorCaptureReliable: true, captureMethod: compositorCapture, visiblePixelRatio: 0.0667, highContrastPixelRatio: 0.28, distinctSampledColors: 180 })).toBe("visible");
  });

  it("does not treat a direct WebGL canvas snapshot as evidence of what WebKit presented", () => {
    expect(classifyB2VisibleRender({ available: true, compositorCaptureReliable: true, captureMethod: "canvas-snapshot", visiblePixelRatio: 0, distinctSampledColors: 1 })).toBe("unavailable");
  });

  it("reports unavailable when the app-equivalent WebGL screenshot probe cannot preserve the presented pixels", () => {
    expect(classifyB2VisibleRender({ available: true, compositorCaptureReliable: false, captureMethod: compositorCapture, visiblePixelRatio: 0.0364, highContrastPixelRatio: 0, distinctSampledColors: 75 })).toBe("unavailable");
  });
});

describe("B2 dynamic resize classification", () => {
  it("keeps WebKit compositor loss unavailable when WebGL context and rendering continue", () => {
    expect(classifyB2DynamicResize({ engine: "webkit", renderStatus: "blank", captureReliable: true, contextLost: false, framesBefore: 55, framesAfter: 58, drawCallsAfter: 337 })).toBe("unavailable");
  });

  it("passes a visible dynamic resize and fails a genuine Chromium blank", () => {
    expect(classifyB2DynamicResize({ engine: "chromium", renderStatus: "visible", captureReliable: true, contextLost: false, framesBefore: 55, framesAfter: 58, drawCallsAfter: 337 })).toBe("passed");
    expect(classifyB2DynamicResize({ engine: "chromium", renderStatus: "blank", captureReliable: true, contextLost: false, framesBefore: 55, framesAfter: 58, drawCallsAfter: 337 })).toBe("failed");
  });

  it("does not hide a stopped or lost WebKit renderer as an emulation limitation", () => {
    expect(classifyB2DynamicResize({ engine: "webkit", renderStatus: "blank", captureReliable: true, contextLost: true, framesBefore: 55, framesAfter: 55, drawCallsAfter: 337 })).toBe("failed");
    expect(classifyB2DynamicResize({ engine: "webkit", renderStatus: "unavailable", captureReliable: false, contextLost: false, framesBefore: 55, framesAfter: 58, drawCallsAfter: 337 })).toBe("unavailable");
  });
});

describe("B2 browser error classification", () => {
  it("classifies only synthetic pointer-capture errors inside the exact gesture window as expected", () => {
    const result = classifyB2BrowserErrors({
      page: ["The object can not be found here."],
      console: [],
      failedRequests: [{ url: "http://localhost/api/v1/training/body-map/analytics?months=1", error: "Load request cancelled" }],
      badResponses: [],
    }, 0, 1);
    expect(result.expected.syntheticTouchPointerCaptureErrorSource).toContain("QA-injected untrusted touch PointerEvents");
    expect(result.expected.syntheticTouchPointerCapturePageErrors).toHaveLength(1);
    expect(result.unexpected.failedRequests).toHaveLength(1);
    expect(result.unexpectedCount).toBe(1);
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

  it("does not suppress unrelated 401 or canceled requests based on URL or message counts", () => {
    const result = classifyB2BrowserErrors({
      page: [],
      console: ["Failed to load resource: 401 (Unauthorized)"],
      failedRequests: [{ url: "http://localhost/api/v1/training/body-map/analytics?months=1", error: "net::ERR_ABORTED" }],
      badResponses: [{ url: "http://localhost/api/v1/training/body-map/analytics?months=1", status: 401 }],
    }, 0, 0);
    expect(result.unexpectedCount).toBe(3);
  });
});
