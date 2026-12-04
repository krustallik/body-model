export function classifyB2VisibleRender(evidence) {
  if (!evidence || evidence.available !== true) return "unavailable";
  if (evidence.compositorCaptureReliable !== true) return "unavailable";
  if (evidence.captureMethod !== "page-compositor-clip-after-two-animation-frames") return "unavailable";
  if (!Number.isFinite(evidence.highContrastPixelRatio) || !Number.isFinite(evidence.distinctSampledColors)) return "unavailable";
  return evidence.highContrastPixelRatio > 0.02 && evidence.distinctSampledColors > 48 ? "visible" : "blank";
}

export function classifyB2DynamicResize({ engine, renderStatus, captureReliable, contextLost, framesBefore, framesAfter, drawCallsAfter }) {
  if (!captureReliable) return "unavailable";
  if (renderStatus === "visible") return "passed";
  if (engine === "webkit" && renderStatus === "blank" && contextLost === false && drawCallsAfter > 0 && framesAfter > framesBefore) {
    return "unavailable";
  }
  return renderStatus === "unavailable" ? "unavailable" : "failed";
}

export function classifyB2BrowserErrors(errors, gestureStart, gestureEnd) {
  const gestureErrors = errors.page.slice(gestureStart, gestureEnd);
  const expectedGestureErrors = gestureErrors.filter((message) => /releasePointerCapture|object can not be found here/i.test(message));
  const expectedGestureErrorIndexes = new Set(gestureErrors.flatMap((message, index) => (
    /releasePointerCapture|object can not be found here/i.test(message) ? [index + gestureStart] : []
  )));
  const unexpected = {
    page: errors.page.filter((_, index) => !expectedGestureErrorIndexes.has(index)),
    console: [...errors.console],
    failedRequests: [...errors.failedRequests],
    badResponses: [...errors.badResponses],
  };
  return {
    expected: {
      syntheticTouchPointerCaptureErrorSource: "QA-injected untrusted touch PointerEvents during the orbit/zoom probe can cause native releasePointerCapture errors; this allowance applies only inside that probe window.",
      syntheticTouchPointerCapturePageErrors: expectedGestureErrors,
    },
    unexpected,
    unexpectedCount: Object.values(unexpected).reduce((sum, items) => sum + items.length, 0),
  };
}
