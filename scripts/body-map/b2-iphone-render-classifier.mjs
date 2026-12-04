export function classifyB2VisibleRender(evidence) {
  if (!evidence || evidence.available !== true) return "unavailable";
  if (!Number.isFinite(evidence.visiblePixelRatio) || !Number.isFinite(evidence.distinctSampledColors)) return "unavailable";
  return evidence.visiblePixelRatio > 0.02 && evidence.distinctSampledColors > 48 ? "visible" : "blank";
}

export function classifyB2BrowserErrors(errors, gestureStart, gestureEnd) {
  const isAnalyticsRequest = (url) => url.includes("/api/v1/training/body-map/analytics");
  const mockedUnauthorizedResponses = errors.badResponses.filter((item) => item.status === 401 && isAnalyticsRequest(item.url));
  const unauthorizedConsole = errors.console.filter((message) => /401\s*\(Unauthorized\)/i.test(message));
  const expectedUnauthorizedConsole = unauthorizedConsole.slice(0, mockedUnauthorizedResponses.length);
  const gestureErrors = errors.page.slice(gestureStart, gestureEnd);
  const expectedGestureErrors = gestureErrors.filter((message) => /releasePointerCapture|object can not be found here/i.test(message));
  const navigationCancelledAnalyticsRequests = errors.failedRequests.filter((item) => (
    isAnalyticsRequest(item.url) && /ERR_ABORTED|Load request cancelled/i.test(item.error ?? "")
  ));
  const expectedGestureErrorIndexes = new Set(gestureErrors.flatMap((message, index) => (
    /releasePointerCapture|object can not be found here/i.test(message) ? [index + gestureStart] : []
  )));
  const expectedConsoleErrorIndexes = new Set();
  for (const message of expectedUnauthorizedConsole) {
    const index = errors.console.findIndex((candidate, candidateIndex) => candidate === message && !expectedConsoleErrorIndexes.has(candidateIndex));
    if (index >= 0) expectedConsoleErrorIndexes.add(index);
  }
  const expectedFailedRequestIndexes = new Set(navigationCancelledAnalyticsRequests.map((item) => errors.failedRequests.indexOf(item)));
  const expectedBadResponseIndexes = new Set(mockedUnauthorizedResponses.map((item) => errors.badResponses.indexOf(item)));
  const unexpected = {
    page: errors.page.filter((_, index) => !expectedGestureErrorIndexes.has(index)),
    console: errors.console.filter((_, index) => !expectedConsoleErrorIndexes.has(index)),
    failedRequests: errors.failedRequests.filter((_, index) => !expectedFailedRequestIndexes.has(index)),
    badResponses: errors.badResponses.filter((_, index) => !expectedBadResponseIndexes.has(index)),
  };
  return {
    expected: {
      syntheticTouchPointerCaptureErrorSource: "QA-injected untrusted touch PointerEvents during the orbit/zoom probe can cause native releasePointerCapture errors; this allowance applies only inside that probe window.",
      syntheticTouchPointerCapturePageErrors: expectedGestureErrors,
      mockedAnalyticsUnauthorizedResponses: mockedUnauthorizedResponses,
      mockedAnalyticsUnauthorizedConsoleErrors: expectedUnauthorizedConsole,
      navigationCancelledAnalyticsRequests,
    },
    unexpected,
    unexpectedCount: Object.values(unexpected).reduce((sum, items) => sum + items.length, 0),
  };
}
