import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { chromium, webkit } from "playwright";
import { classifyB2BrowserErrors, classifyB2VisibleRender } from "./b2-iphone-render-classifier.mjs";

const baseUrl = process.env.BODY_MAP_QA_URL ?? "http://127.0.0.1:3337/qa/body-map-iphone";
const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
const outputDir = resolve(process.env.BODY_MAP_QA_OUTPUT ?? `artifacts/b2-iphone-workflow-${stamp}`);
const analyticsFixture = await readFile(resolve("tests/fixtures/refactor-comparator/body-map-ui-baseline/bodymap/api-analytics-empty-window.json"), "utf8");
await mkdir(outputDir, { recursive: false });

function sanitizeResourcePath(href) {
  const url = new URL(href);
  const version = url.searchParams.getAll("v");
  const run = url.searchParams.getAll("qaRun");
  const suffix = version.length === 1 && /^[a-f0-9]{64}$/.test(version[0] ?? "")
    ? `?v=${version[0]}${run.length === 1 && /^[a-f0-9]{32}$/.test(run[0] ?? "") ? `&qaRun=${run[0]}` : ""}`
    : "";
  return `${url.pathname}${suffix}`;
}

async function visibleRenderEvidence(page, screenshotPath) {
  const canvas = page.locator("canvas").first();
  const dimensions = await canvas.evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = element.getBoundingClientRect();
    return {
      width: element.width,
      height: element.height,
      clip: { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height },
    };
  });
  if (!dimensions.width || !dimensions.height || !dimensions.clip.width || !dimensions.clip.height) {
    return { available: false, reason: "Canvas has no drawing or visible layout dimensions", canvasWidth: dimensions.width, canvasHeight: dimensions.height, captureMethod: "page-compositor-clip-after-two-animation-frames" };
  }
  // Capture the composited page pixels. WebKit may clear a WebGL drawing buffer
  // after presentation, so a direct canvas snapshot can be black while the user
  // sees the correctly composited frame.
  let decoded;
  try {
    const image = await page.screenshot({ animations: "disabled", clip: dimensions.clip });
    await writeFile(screenshotPath, image);
    decoded = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch (error) {
    return { available: false, reason: `Composited page capture unavailable: ${String(error)}`, canvasWidth: dimensions.width, canvasHeight: dimensions.height, captureMethod: "page-compositor-clip-after-two-animation-frames" };
  }
  const { data: pixels, info } = decoded;
  if (!info.width || !info.height) return { available: false, reason: "Composited canvas screenshot is empty", canvasWidth: info.width, canvasHeight: info.height, captureMethod: "page-compositor-clip-after-two-animation-frames" };
  const width = info.width;
  const height = info.height;
  let sampledCount = 0;
  let visibleCount = 0;
  let highContrastCount = 0;
  const colors = new Set();
  for (let index = 0; index < pixels.length; index += 12) {
    const red = pixels[index] ?? 0;
    const green = pixels[index + 1] ?? 0;
    const blue = pixels[index + 2] ?? 0;
    sampledCount += 1;
    if (Math.max(red, green, blue) > 36) visibleCount += 1;
    if (Math.max(red, green, blue) > 80) highContrastCount += 1;
    colors.add(`${red >> 3}:${green >> 3}:${blue >> 3}`);
  }
  return {
    available: true,
    captureMethod: "page-compositor-clip-after-two-animation-frames",
    screenshotArtifact: screenshotPath,
    canvasWidth: width,
    canvasHeight: height,
    sampledPixelCount: sampledCount,
    visiblePixelRatio: Number((visibleCount / Math.max(1, sampledCount)).toFixed(4)),
    highContrastPixelRatio: Number((highContrastCount / Math.max(1, sampledCount)).toFixed(4)),
    distinctSampledColors: colors.size,
  };
}

async function getWebglDiagnostics(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const debug = window.__bodycastBodyMapDebug;
    const gl = canvas?.getContext("webgl2");
    if (!canvas || !debug || !gl) return { available: false, reason: "WebGL2 context or Body Map renderer probe unavailable" };
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    const attributes = gl.getContextAttributes();
    return {
      available: true,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      rendererMetrics: debug.getRendererInfo(),
      webgl: {
        version: gl.getParameter(gl.VERSION),
        shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
        vendor: gl.getParameter(gl.VENDOR),
        renderer: gl.getParameter(gl.RENDERER),
        unmaskedVendor: debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : null,
        unmaskedRenderer: debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : null,
        drawingBufferWidth: gl.drawingBufferWidth,
        drawingBufferHeight: gl.drawingBufferHeight,
        contextAttributes: attributes ? {
          alpha: attributes.alpha,
          antialias: attributes.antialias,
          depth: attributes.depth,
          preserveDrawingBuffer: attributes.preserveDrawingBuffer,
          powerPreference: attributes.powerPreference,
        } : null,
        contextLossDetected: gl.isContextLost(),
        error: gl.getError(),
      },
    };
  });
}

async function getSceneViewportDiagnostics(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const debug = window.__bodycastBodyMapDebug;
    if (!canvas || !debug) return { available: false, reason: "Body Map canvas or QA diagnostics unavailable" };
    const rect = canvas.getBoundingClientRect();
    return {
      available: true,
      viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
      canvas: { drawingWidth: canvas.width, drawingHeight: canvas.height, cssWidth: rect.width, cssHeight: rect.height },
      cameraPosition: debug.getCameraPosition(),
      cameraTarget: debug.getCameraTarget(),
      renderer: debug.getRendererInfo(),
      contextLost: canvas.getContext("webgl2")?.isContextLost() ?? null,
    };
  });
}

function assertSceneViewportDiagnostics(diagnostics, label) {
  assert.equal(diagnostics.available, true, `${label}: Body Map renderer diagnostics unavailable`);
  assert.equal(diagnostics.contextLost, false, `${label}: WebGL context is lost`);
  assert.ok(diagnostics.canvas.drawingWidth > 0 && diagnostics.canvas.drawingHeight > 0, `${label}: drawing buffer collapsed`);
  assert.ok(diagnostics.renderer.renderedFrames > 0 && diagnostics.renderer.drawCalls > 0, `${label}: scene has not rendered geometry`);
  assert.ok(diagnostics.cameraPosition.length === 3 && diagnostics.cameraPosition.every(Number.isFinite), `${label}: camera position is invalid`);
  assert.ok(diagnostics.cameraTarget.length === 3 && diagnostics.cameraTarget.every(Number.isFinite), `${label}: camera target is invalid`);
}

async function probeWebglCapturePipeline(context, preserveDrawingBuffer) {
  const page = await context.newPage();
  try {
    await page.setContent(`<canvas id="probe" width="128" height="128" style="width:128px;height:128px"></canvas><script>
      const canvas = document.querySelector('#probe');
      const gl = canvas.getContext('webgl2', { alpha: false, preserveDrawingBuffer: ${preserveDrawingBuffer} });
      if (!gl) { window.__b2Probe = { available: false }; }
      else {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0.95, 0.05, 0.75, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.finish();
        const pixel = new Uint8Array(4);
        gl.readPixels(64, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        window.__b2Probe = {
          available: true,
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          version: gl.getParameter(gl.VERSION),
          vendor: gl.getParameter(gl.VENDOR),
          renderer: gl.getParameter(gl.RENDERER),
          preserveDrawingBuffer: gl.getContextAttributes()?.preserveDrawingBuffer ?? null,
          contextLost: gl.isContextLost(),
          error: gl.getError(),
          framebufferPixel: [...pixel],
        };
      }
    </script>`);
    const framebuffer = await page.evaluate(() => window.__b2Probe);
    if (!framebuffer?.available) return { framebuffer, screenshot: null };
    const image = await page.locator("#probe").screenshot();
    const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const center = ((Math.floor(info.height / 2) * info.width) + Math.floor(info.width / 2)) * 3;
    const screenshotPixel = [...data.slice(center, center + 3)];
    const expected = framebuffer.framebufferPixel.slice(0, 3);
    const screenshotMatchesFramebuffer = screenshotPixel.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= 32);
    return { framebuffer, screenshot: { width: info.width, height: info.height, centerPixel: screenshotPixel, matchesFramebuffer: screenshotMatchesFramebuffer } };
  } finally {
    await page.close();
  }
}

async function dispatchMobileTouchOrbit(page) {
  return page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const debug = window.__bodycastBodyMapDebug;
    if (!canvas || !debug) throw new Error("3D canvas or Body Map camera probe is unavailable");
    const rect = canvas.getBoundingClientRect();
    const before = debug.getCameraPosition();
    Object.defineProperty(canvas, "setPointerCapture", { configurable: true, value: () => undefined });
    Object.defineProperty(canvas, "hasPointerCapture", { configurable: true, value: () => false });
    Object.defineProperty(canvas, "releasePointerCapture", { configurable: true, value: () => undefined });
    const event = (type, pointerId, x, y, isPrimary) => new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType: "touch",
      isPrimary,
      button: type === "pointermove" ? -1 : 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    });
    canvas.dispatchEvent(event("pointerdown", 81, rect.left + rect.width * 0.64, rect.top + rect.height * 0.5, true));
    canvas.dispatchEvent(event("pointermove", 81, rect.left + rect.width * 0.73, rect.top + rect.height * 0.56, true));
    await new Promise((resolve) => setTimeout(resolve, 120));
    canvas.dispatchEvent(event("pointerup", 81, rect.left + rect.width * 0.73, rect.top + rect.height * 0.56, true));
    await new Promise((resolve) => setTimeout(resolve, 350));
    return { before, after: debug.getCameraPosition() };
  });
}

async function dispatchMobileTouchZoom(page) {
  return page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const debug = window.__bodycastBodyMapDebug;
    if (!canvas || !debug) throw new Error("3D canvas or Body Map camera probe is unavailable");
    const rect = canvas.getBoundingClientRect();
    const distance = () => {
      const camera = debug.getCameraPosition();
      const target = debug.getCameraTarget();
      return Math.hypot((camera[0] ?? 0) - (target[0] ?? 0), (camera[1] ?? 0) - (target[1] ?? 0), (camera[2] ?? 0) - (target[2] ?? 0));
    };
    const before = distance();
    Object.defineProperty(canvas, "setPointerCapture", { configurable: true, value: () => undefined });
    Object.defineProperty(canvas, "hasPointerCapture", { configurable: true, value: () => false });
    Object.defineProperty(canvas, "releasePointerCapture", { configurable: true, value: () => undefined });
    const event = (type, pointerId, x, isPrimary) => new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType: "touch",
      isPrimary,
      button: type === "pointermove" ? -1 : 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: rect.left + rect.width * x,
      clientY: rect.top + rect.height * 0.5,
    });
    canvas.dispatchEvent(event("pointerdown", 82, 0.46, true));
    canvas.dispatchEvent(event("pointerdown", 83, 0.54, false));
    canvas.dispatchEvent(event("pointermove", 82, 0.34, true));
    canvas.dispatchEvent(event("pointermove", 83, 0.66, false));
    await new Promise((resolve) => setTimeout(resolve, 120));
    canvas.dispatchEvent(event("pointerup", 82, 0.34, true));
    canvas.dispatchEvent(event("pointerup", 83, 0.66, false));
    await new Promise((resolve) => setTimeout(resolve, 350));
    return { before, after: distance() };
  });
}

const results = [];
const validationFailures = [];
for (const [engineName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch({ headless: true, ...(engineName === "chromium" ? { args: ["--enable-webgl", "--ignore-gpu-blocklist"] } : {}) });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await context.addInitScript((fixture) => {
      const browserFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const pathname = new URL(href, location.href).pathname;
        const json = (body) => Promise.resolve(new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
        if (pathname.startsWith("/api/auth/")) return json("null");
        if (pathname === "/api/v1/profile") return json(JSON.stringify({ profile: { locale: "uk" } }));
        if (pathname === "/api/v1/training/body-map/analytics") return json(fixture);
        return browserFetch(input, init);
      };
    }, analyticsFixture);
    const webglCaptureProbe = {
      appEquivalent: await probeWebglCapturePipeline(context, false),
      preservedBufferControl: await probeWebglCapturePipeline(context, true),
    };
    const compositorCaptureReliable = webglCaptureProbe.appEquivalent.screenshot?.matchesFramebuffer === true;
    const page = await context.newPage();
    const errors = { page: [], console: [], failedRequests: [], badResponses: [] };
    const glbRequests = [];
    const glbResponses = [];
    const pendingGlbResponseEvidence = [];
    page.on("pageerror", (error) => errors.page.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.console.push(message.text()); });
    page.on("request", (request) => { if (/\.glb(?:$|[?#])/i.test(request.url())) glbRequests.push(request.url()); });
    page.on("requestfailed", (request) => errors.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
    page.on("response", (response) => {
      if (response.status() >= 400) errors.badResponses.push({ url: response.url(), status: response.status() });
      if (!/\.glb(?:$|[?#])/i.test(response.url())) return;
      pendingGlbResponseEvidence.push(Promise.all([
        response.allHeaders(),
        response.request().sizes().catch(() => null),
      ]).then(([headers, sizes]) => {
        glbResponses.push({
          resourcePath: sanitizeResourcePath(response.url()),
          status: response.status(),
          cacheControl: headers["cache-control"] ?? null,
          age: headers.age ?? null,
          cacheStatus: headers["cache-status"] ?? null,
          xCache: headers["x-cache"] ?? null,
          fromServiceWorker: response.fromServiceWorker(),
          sizes,
        });
      }).catch(() => {
        glbResponses.push({ resourcePath: sanitizeResourcePath(response.url()), status: response.status(), cacheControl: null, age: null, cacheStatus: null, xCache: null, fromServiceWorker: null, sizes: null });
      }));
    });

    const route = await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    assert.equal(route?.status(), 200, `${engineName}: QA route did not return 200`);
    await page.getByRole("heading", { name: "Перевірка 3D-карти тіла" }).waitFor({ state: "visible" });
    const responsiveChecks = [];
    for (const width of [360, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, scrollWidth: document.documentElement.scrollWidth }));
      assert.ok(dimensions.scrollWidth <= dimensions.viewport + 1, `${engineName}: welcome screen overflows at ${width}px`);
      responsiveChecks.push({ width, ...dimensions });
      await page.screenshot({ path: resolve(outputDir, `${engineName}-welcome-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    assert.equal(glbRequests.length, 0, `${engineName}: model loaded before Start`);
    assert.equal(await page.evaluate(() => typeof window.__bodycastBodyMapDebug), "undefined", `${engineName}: QA debug probes were exposed before Start`);
    await page.getByRole("button", { name: "Почати тестування" }).tap();

    const awaitScene = async () => {
      const ready = page.waitForFunction(() => {
        const viewport = document.querySelector('[data-testid="glb-viewport"]');
        return viewport?.getAttribute("data-renderer-available") === "true"
          && Number(viewport.getAttribute("data-scene-mesh-count")) > 0
          && viewport.getAttribute("data-focus-ready") === "true"
          && typeof window.__bodycastBodyMapDebug?.getPickCandidates === "function";
      }, undefined, { timeout: 95_000 }).then(() => "ready");
      const failed = page.getByRole("heading", { name: "Потрібен повторний запуск" })
        .waitFor({ state: "visible", timeout: 95_000 }).then(() => "failed");
      const outcome = await Promise.race([ready, failed]);
      assert.equal(outcome, "ready", `${engineName}: QA ended before a 3D scene became ready: ${(await page.locator("body").innerText()).slice(0, 500)}`);
    };
    await awaitScene();
    const canvasTouchAction = await page.locator("canvas").first().evaluate((canvas) => getComputedStyle(canvas).touchAction);
    assert.equal(canvasTouchAction, "none", `${engineName}: browser may take over canvas gestures (computed touch-action=${canvasTouchAction})`);
    const webglDiagnostics = await getWebglDiagnostics(page);
    const sceneBeforeResponsiveResize = await getSceneViewportDiagnostics(page);
    assertSceneViewportDiagnostics(sceneBeforeResponsiveResize, `${engineName} before responsive resize`);
    await page.waitForTimeout(120);
    const firstVisibleRenderEvidence = await visibleRenderEvidence(page, resolve(outputDir, `${engineName}-render-compositor-first.png`));
    const firstRenderStatus = classifyB2VisibleRender({ ...firstVisibleRenderEvidence, compositorCaptureReliable });
    if (firstRenderStatus !== "visible") validationFailures.push(`${engineName}: first run render status is ${firstRenderStatus} (${JSON.stringify(firstVisibleRenderEvidence)})`);
    const responsiveScene = [];
    for (const width of [360, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(120);
      const dimensions = await page.evaluate(() => {
        const viewer = document.querySelector('[data-testid="glb-viewport"]');
        return {
          viewport: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          viewerWidth: viewer?.getBoundingClientRect().width ?? 0,
          viewerHeight: viewer?.getBoundingClientRect().height ?? 0,
        };
      });
      assert.ok(dimensions.scrollWidth <= dimensions.viewport + 1, `${engineName}: loaded BodyMap overflows at ${width}px`);
      assert.ok(dimensions.viewerWidth > 0 && dimensions.viewerHeight > 0, `${engineName}: loaded BodyMap viewport collapsed at ${width}px`);
      responsiveScene.push({ width, ...dimensions });
      await page.screenshot({ path: resolve(outputDir, `${engineName}-scene-${width}.png`) });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    const postResizeRenderEvidence = await visibleRenderEvidence(page, resolve(outputDir, `${engineName}-render-compositor-after-resize.png`));
    const postResizeRenderStatus = classifyB2VisibleRender({ ...postResizeRenderEvidence, compositorCaptureReliable });
    if (postResizeRenderStatus !== "visible") validationFailures.push(`${engineName}: viewport-resize render status is ${postResizeRenderStatus} (${JSON.stringify(postResizeRenderEvidence)})`);
    await page.waitForTimeout(2000);
    const postResizeDwellEvidence = await visibleRenderEvidence(page, resolve(outputDir, `${engineName}-render-compositor-after-resize-dwell.png`));
    const postResizeDwellStatus = classifyB2VisibleRender({ ...postResizeDwellEvidence, compositorCaptureReliable });
    if (postResizeDwellStatus !== "visible") validationFailures.push(`${engineName}: post-resize 2s dwell render status is ${postResizeDwellStatus} (${JSON.stringify(postResizeDwellEvidence)})`);
    const sceneAfterResponsiveResize = await getSceneViewportDiagnostics(page);
    assertSceneViewportDiagnostics(sceneAfterResponsiveResize, `${engineName} after responsive resize`);
    await page.waitForTimeout(450);
    const firstAssetRequests = [...glbRequests];
    assert.ok(firstAssetRequests.length > 0, `${engineName}: no GLB request observed after Start`);
    await page.waitForTimeout(450);
    const chestPoint = await page.evaluate(() => window.__bodycastBodyMapDebug.getPickCandidates().find((item) => item.groupId === "chest"));
    assert.ok(chestPoint, `${engineName}: no raycastable chest point available`);
    const targetAtChest = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName.toLowerCase(), chestPoint);
    assert.equal(targetAtChest, "canvas", `${engineName}: QA overlay blocks the muscle pick target (${targetAtChest})`);
    const raycastAtChest = await page.evaluate(({ x, y }) => window.__bodycastBodyMapDebug.getPickAtClient(x, y), chestPoint);
    await page.screenshot({ path: resolve(outputDir, `${engineName}-scene-before-pick.png`), fullPage: true });
    await page.touchscreen.tap(Math.round(chestPoint.x), Math.round(chestPoint.y));
    await page.waitForFunction(() => document.querySelector('[data-testid="glb-viewport"]')?.getAttribute("data-focus-ready") === "true", undefined, { timeout: 15_000 });
    await page.waitForTimeout(350);
    const pickedGroup = await page.locator('[data-testid="glb-viewport"]').getAttribute("data-navigation-group");
    await page.screenshot({ path: resolve(outputDir, `${engineName}-scene-after-pick.png`), fullPage: true });
    assert.equal(pickedGroup, "chest", `${engineName}: touch did not select chest (raycast=${JSON.stringify(raycastAtChest)}, target=${targetAtChest})`);
    await page.waitForTimeout(1500);
    const postInteractionRenderEvidence = await visibleRenderEvidence(page, resolve(outputDir, `${engineName}-render-compositor-after-resize-interaction.png`));
    const postInteractionRenderStatus = classifyB2VisibleRender({ ...postInteractionRenderEvidence, compositorCaptureReliable });
    if (postInteractionRenderStatus !== "visible") validationFailures.push(`${engineName}: post-resize interaction render status is ${postInteractionRenderStatus} (${JSON.stringify(postInteractionRenderEvidence)})`);
    const sceneAfterResizeInteraction = await getSceneViewportDiagnostics(page);
    assertSceneViewportDiagnostics(sceneAfterResizeInteraction, `${engineName} after resize and touch interaction`);

    const gestureErrorStart = errors.page.length;
    const touchOrbit = await dispatchMobileTouchOrbit(page);
    const orbitCameraDelta = Math.sqrt(touchOrbit.before.reduce((sum, item, index) => sum + ((touchOrbit.after[index] ?? 0) - item) ** 2, 0));
    assert.ok(orbitCameraDelta > 0.02, `${engineName}: touch-pointer orbit did not move the camera (${orbitCameraDelta})`);
    const touchZoom = await dispatchMobileTouchZoom(page);
    const zoomDistanceDelta = touchZoom.after - touchZoom.before;
    assert.ok(Math.abs(zoomDistanceDelta) > 0.02, `${engineName}: two-pointer pinch did not change camera distance (${zoomDistanceDelta})`);
    const gestureErrorEnd = errors.page.length;
    await page.screenshot({ path: resolve(outputDir, `${engineName}-scene-first-load.png`), fullPage: true });
    const firstDocumentTimeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.waitForFunction(() => {
      try {
        return JSON.parse(sessionStorage.getItem("bodycast-b2-iphone-qa-run-v2") ?? "null")?.pending?.mode === "repeat-load";
      }
      catch { return false; }
    }, undefined, { timeout: 150_000 });
    await page.waitForFunction((initialTimeOrigin) => performance.timeOrigin !== initialTimeOrigin, firstDocumentTimeOrigin, { timeout: 30_000 });
    await awaitScene();
    const repeatVisibleRenderEvidence = await visibleRenderEvidence(page, resolve(outputDir, `${engineName}-render-compositor-repeat.png`));
    const repeatRenderStatus = classifyB2VisibleRender({ ...repeatVisibleRenderEvidence, compositorCaptureReliable });
    if (repeatRenderStatus !== "visible") validationFailures.push(`${engineName}: repeat run render status is ${repeatRenderStatus} (${JSON.stringify(repeatVisibleRenderEvidence)})`);
    const allAssets = [...glbRequests];
    const repeatedAssetRequests = allAssets.slice(firstAssetRequests.length);
    assert.ok(repeatedAssetRequests.length > 0, `${engineName}: repeat load did not request the GLB through the browser cache`);
    const repeatCamera = await page.evaluate(() => window.__bodycastBodyMapDebug.getCameraPosition());
    const secondPoint = await page.evaluate(() => window.__bodycastBodyMapDebug.getPickCandidates().find((item) => item.groupId === "chest"));
    await page.touchscreen.tap(Math.round(secondPoint.x), Math.round(secondPoint.y));
    await page.waitForTimeout(500);
    await page.getByRole("heading", { name: "Тестування завершено" }).waitFor({ state: "visible", timeout: 150_000 });
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Завантажити звіт JSON" }).tap();
    const download = await downloadPromise;
    const reportPath = resolve(outputDir, `${engineName}-report.json`);
    await download.saveAs(reportPath);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.runs.length, 2);
    assert.equal(report.schemaVersion, 6);
    assert.equal("candidateSha" in report, false, `${engineName}: report claims a page-provided build SHA`);
    assert.equal(report.loadedBuildIdentity, "unverified", `${engineName}: report does not disclose unverified bundle identity`);
    assert.deepEqual(report.runs.map((run) => run.mode), ["first-load", "repeat-load"]);
    assert.equal(report.cacheComparison.sameVersionedAssetPaths, true, `${engineName}: versioned asset path changed between sequence stages`);
    assert.ok(report.cacheComparison.matchingResourcePaths.every((path) => /\.glb\?v=[a-f0-9]{64}&qaRun=[a-f0-9]{32}$/.test(path)), `${engineName}: cache comparison accepted an unversioned or reused QA key`);
    if (report.cacheComparison.browserCacheAcceptance !== "passed") {
      validationFailures.push(`${engineName}: browser-cache acceptance is ${report.cacheComparison.browserCacheAcceptance} (${report.cacheComparison.browserCacheOutcome})`);
    }
    assert.ok(report.runs.every((run) => run.interactions.some((interaction) => interaction.pointerType === "touch")), `${engineName}: touch interaction was not captured`);
    await Promise.all(pendingGlbResponseEvidence);
    await page.getByText(/Звіт JSON завантажено/).waitFor({ state: "visible" });
    const errorClassification = classifyB2BrowserErrors(errors, gestureErrorStart, gestureErrorEnd);
    if (errorClassification.unexpectedCount > 0) {
      validationFailures.push(`${engineName}: unexpected page, console, request, or response errors: ${errorClassification.unexpectedCount}`);
    }

    const loadErrorPage = await context.newPage();
    const loadErrors = [];
    const retryGlbResponses = [];
    loadErrorPage.on("requestfailed", (request) => { if (/\.glb(?:$|[?#])/i.test(request.url())) loadErrors.push(request.failure()?.errorText ?? "failed"); });
    loadErrorPage.on("response", (response) => { if (/\.glb(?:$|[?#])/i.test(response.url())) retryGlbResponses.push(response.status()); });
    await loadErrorPage.route(/\.glb(?:$|[?#])/, (requestRoute) => requestRoute.abort());
    await loadErrorPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await loadErrorPage.getByRole("button", { name: "Почати тестування" }).tap();
    await loadErrorPage.waitForTimeout(1500);
    assert.ok(loadErrors.length > 0, `${engineName}: synthetic failed GLB request was not observed`);
    await loadErrorPage.getByRole("heading", { name: "Потрібен повторний запуск" }).waitFor({ state: "visible", timeout: 15_000 });
    await loadErrorPage.unroute(/\.glb(?:$|[?#])/);
    await loadErrorPage.getByRole("button", { name: "Почати знову" }).tap();
    await loadErrorPage.getByRole("button", { name: "Почати тестування" }).waitFor({ state: "visible" });
    await loadErrorPage.getByRole("button", { name: "Почати тестування" }).tap();
    await loadErrorPage.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="glb-viewport"]');
      return viewport?.getAttribute("data-renderer-available") === "true"
        && Number(viewport.getAttribute("data-scene-mesh-count")) > 0
        && viewport.getAttribute("data-focus-ready") === "true"
        && typeof window.__bodycastBodyMapDebug?.getPickCandidates === "function";
    }, undefined, { timeout: 95_000 });
    assert.ok(retryGlbResponses.includes(200), `${engineName}: a new run after retry did not successfully reload the GLB`);
    await loadErrorPage.screenshot({ path: resolve(outputDir, `${engineName}-load-error-retry.png`), fullPage: true });

    results.push({
      engine: engineName,
      version: browser.version(),
      viewport: { width: 390, height: 844 },
      routeStatus: route.status(),
      responsiveWelcome: responsiveChecks,
      responsiveScene,
      modelRequestsBeforeStart: 0,
      apiFixtureDelivery: "page-fetch fixture; no Playwright request routing, preserving the browser HTTP cache",
      firstLoadRequestCount: firstAssetRequests.length,
      repeatLoadRequestCount: repeatedAssetRequests.length,
      webglCaptureProbe,
      compositorCaptureReliable,
      webglDiagnostics,
      sceneBeforeResponsiveResize,
      sceneAfterResponsiveResize,
      sceneAfterResizeInteraction,
      firstVisibleRenderEvidence,
      firstRenderStatus,
      postResizeRenderEvidence,
      postResizeRenderStatus,
      postResizeDwellEvidence,
      postResizeDwellStatus,
      postInteractionRenderEvidence,
      postInteractionRenderStatus,
      repeatVisibleRenderEvidence,
      repeatRenderStatus,
      selectedMuscleByTouch: "chest",
      cameraChangeAfterTouchPointerOrbit: Number(orbitCameraDelta.toFixed(5)),
      cameraDistanceDeltaAfterTwoTouchPointerPinch: Number(zoomDistanceDelta.toFixed(5)),
      repeatCamera: repeatCamera.map((value) => Number(value.toFixed(4))),
      reportDownload: reportPath,
      reportCacheComparison: report.cacheComparison,
      cacheMeasurementStatus: report.cacheComparison.browserCacheOutcome,
      cacheAcceptanceStatus: report.cacheComparison.browserCacheAcceptance,
      glbResponseCacheHeaders: glbResponses,
      failedGlbRequestObserved: true,
      retryReturnedToStart: true,
      retryStartedNewModelRun: true,
      interactionFlowStatus: errorClassification.unexpectedCount === 0 ? "passed" : "failed",
      visibleRenderStatus: firstRenderStatus === "visible" && postResizeRenderStatus === "visible" && postResizeDwellStatus === "visible" && postInteractionRenderStatus === "visible" && repeatRenderStatus === "visible" ? "passed" : "failed",
      loadedBuildIdentity: "unverified",
      renderDiagnosis: firstRenderStatus === "blank" || repeatRenderStatus === "blank"
        ? "The page-compositor capture lacks high-contrast Body Map pixels even though the scene reports draw calls. This records the observed browser output; it does not localize a physical Safari defect."
        : postResizeRenderStatus === "blank" || postResizeDwellStatus === "blank" || postInteractionRenderStatus === "blank"
          ? "The scene was visible before the responsive viewport sweep but became blank afterward. A 2s dwell and a touch selection/invalidation did not restore pixels; camera position/target, drawing-buffer size, frame count, draw calls, and context-loss diagnostics are included. This is a repeatable Playwright WebKit emulation result, not evidence about physical iPhone Safari."
        : !compositorCaptureReliable
          ? "The app-equivalent WebGL capture probe failed to preserve the drawn pixel in Playwright page screenshots; the viewer screenshot result is unavailable. The preserved-buffer control is diagnostic only and does not change the app renderer."
          : "Captured canvas passed the high-contrast visible-render threshold.",
      emulationLimit: "Playwright mobile WebKit is touch emulation, not a physical iPhone. The touchscreen API does not expose trusted drag or two-finger pinch gestures, so orbit and zoom are exercised with synthetic touch PointerEvents in the mobile context. A post-resize blank capture in WebKit emulation does not establish physical Safari behavior; iPhone orientation changes still need device testing.",
      errorClassification,
      errors,
      status: firstRenderStatus === "visible" && postResizeRenderStatus === "visible" && postResizeDwellStatus === "visible" && postInteractionRenderStatus === "visible" && repeatRenderStatus === "visible" && report.cacheComparison.browserCacheAcceptance === "passed" && errorClassification.unexpectedCount === 0 ? "passed" : "failed",
    });
    await context.close();
  } finally {
    await browser.close();
  }
}

const status = validationFailures.length === 0 ? "passed" : "failed";
await writeFile(resolve(outputDir, "report.json"), `${JSON.stringify({ status, baseUrl, validationFailures, results }, null, 2)}\n`, { flag: "wx" });
console.log(JSON.stringify({ status, outputDir, validationFailures, results }, null, 2));
if (status !== "passed") process.exitCode = 1;
