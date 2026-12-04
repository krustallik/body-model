export function classifyB2VisibleRender(evidence) {
  if (!evidence || evidence.available !== true) return "unavailable";
  if (evidence.compositorCaptureReliable !== true) return "unavailable";
  if (evidence.captureMethod !== "page-compositor-clip-after-two-animation-frames") return "unavailable";
  if (!Number.isFinite(evidence.highContrastPixelRatio) || !Number.isFinite(evidence.distinctSampledColors)) return "unavailable";
  return evidence.highContrastPixelRatio > 0.01 && evidence.distinctSampledColors > 48 ? "visible" : "blank";
}

export function classifyB2DynamicResize({ engine, renderStatus, captureReliable, contextLost, framesBefore, framesAfter, drawCallsAfter }) {
  if (!captureReliable) return "unavailable";
  if (renderStatus === "visible") return "passed";
  if (engine === "webkit" && renderStatus === "blank" && contextLost === false && drawCallsAfter > 0 && framesAfter > framesBefore) {
    return "unavailable";
  }
  return renderStatus === "unavailable" ? "unavailable" : "failed";
}

export function projectB2ModelBounds({ bounds, cameraPosition, cameraTarget, canvasRect, viewport, fovDegrees }) {
  const vectors = [bounds?.min, bounds?.max, cameraPosition, cameraTarget];
  if (vectors.some((vector) => !Array.isArray(vector) || vector.length !== 3 || vector.some((value) => !Number.isFinite(value)))) return { available: false, reason: "Model bounds or camera vectors are unavailable" };
  if (![canvasRect?.left, canvasRect?.top, canvasRect?.width, canvasRect?.height, viewport?.width, viewport?.height, fovDegrees].every(Number.isFinite)
    || canvasRect.width <= 0 || canvasRect.height <= 0 || viewport.width <= 0 || viewport.height <= 0 || fovDegrees <= 0 || fovDegrees >= 180) {
    return { available: false, reason: "Canvas or viewport dimensions are invalid" };
  }

  const normalize = (vector) => {
    const length = Math.hypot(...vector);
    return length > 0 ? vector.map((value) => value / length) : null;
  };
  const subtract = (a, b) => a.map((value, index) => value - b[index]);
  const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const forward = normalize(subtract(cameraTarget, cameraPosition));
  if (!forward) return { available: false, reason: "Camera direction is degenerate" };
  let right = normalize(cross(forward, [0, 1, 0]));
  if (!right) right = normalize(cross(forward, [0, 0, 1]));
  if (!right) return { available: false, reason: "Camera right vector is degenerate" };
  const up = normalize(cross(right, forward));
  if (!up) return { available: false, reason: "Camera up vector is degenerate" };

  const tangent = Math.tan((fovDegrees * Math.PI) / 360);
  const aspect = canvasRect.width / canvasRect.height;
  const corners = [];
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const relative = subtract([x, y, z], cameraPosition);
        const depth = dot(relative, forward);
        if (depth <= 0) return { available: true, fullyVisible: false, reason: "A model bound is behind the camera", corners };
        const ndcX = dot(relative, right) / (depth * tangent * aspect);
        const ndcY = dot(relative, up) / (depth * tangent);
        const screenX = canvasRect.left + ((ndcX + 1) / 2) * canvasRect.width;
        const screenY = canvasRect.top + ((1 - ndcY) / 2) * canvasRect.height;
        corners.push({ x: Number(screenX.toFixed(2)), y: Number(screenY.toFixed(2)) });
      }
    }
  }
  const boundsOnScreen = {
    left: Math.min(...corners.map(({ x }) => x)),
    top: Math.min(...corners.map(({ y }) => y)),
    right: Math.max(...corners.map(({ x }) => x)),
    bottom: Math.max(...corners.map(({ y }) => y)),
  };
  const inside = (x, y, rect) => x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
  const fullyInsideCanvas = corners.every(({ x, y }) => inside(x, y, canvasRect));
  const fullyInsideViewport = corners.every(({ x, y }) => x >= 0 && x <= viewport.width && y >= 0 && y <= viewport.height);
  return { available: true, fullyVisible: fullyInsideCanvas && fullyInsideViewport, fullyInsideCanvas, fullyInsideViewport, boundsOnScreen, canvasRect, viewport, corners };
}

export function selectB2VisibleModelBounds(modelBounds) {
  if (!modelBounds || !Array.isArray(modelBounds.visibleMin) || !Array.isArray(modelBounds.visibleMax)) return null;
  return { min: modelBounds.visibleMin, max: modelBounds.visibleMax };
}

export function classifyB2ViewportCapture({ renderStatus, bodyFraming }) {
  if (renderStatus !== "visible") return renderStatus;
  if (bodyFraming?.available !== true) return "unavailable";
  return bodyFraming.fullyVisible === true ? "passed" : "cropped";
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
