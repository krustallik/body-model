import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";

const baseUrl = process.env.BODY_MAP_QA_URL ?? "http://127.0.0.1:3337/qa/body-map-iphone";
const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
const outputDir = resolve(process.env.BODY_MAP_QA_OUTPUT ?? `artifacts/b2-iphone-workflow-${stamp}`);
await mkdir(outputDir, { recursive: false });

const results = [];
for (const [engineName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch({ headless: true, ...(engineName === "chromium" ? { args: ["--enable-webgl", "--ignore-gpu-blocklist"] } : {}) });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await context.route("**/api/auth/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "null" }));
    await context.route("**/api/v1/profile", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ profile: { locale: "uk" } }) }));
    await context.route("**/api/v1/training/body-map/analytics*", (route) => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "unauthorized" }) }));
    const page = await context.newPage();
    const errors = { page: [], console: [], failedRequests: [], badResponses: [] };
    const glbRequests = [];
    page.on("pageerror", (error) => errors.page.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.console.push(message.text()); });
    page.on("request", (request) => { if (/\.glb(?:$|[?#])/i.test(request.url())) glbRequests.push(request.url()); });
    page.on("requestfailed", (request) => errors.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
    page.on("response", (response) => { if (response.status() >= 400) errors.badResponses.push({ url: response.url(), status: response.status() }); });
    page.on("dialog", (dialog) => dialog.accept());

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
    await page.getByRole("button", { name: "Почати тестування" }).tap();

    const awaitScene = async () => page.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="glb-viewport"]');
      return viewport?.getAttribute("data-renderer-available") === "true"
        && Number(viewport.getAttribute("data-scene-mesh-count")) > 0
        && viewport.getAttribute("data-focus-ready") === "true"
        && typeof window.__bodycastBodyMapDebug?.getPickCandidates === "function";
    }, undefined, { timeout: 90_000 });
    await awaitScene();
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
    const firstCamera = await page.evaluate(() => window.__bodycastBodyMapDebug.getCameraPosition());
    await page.touchscreen.tap(Math.round(chestPoint.x), Math.round(chestPoint.y));
    await page.waitForTimeout(500);
    const pickedGroup = await page.locator('[data-testid="glb-viewport"]').getAttribute("data-navigation-group");
    await page.screenshot({ path: resolve(outputDir, `${engineName}-scene-after-pick.png`), fullPage: true });
    assert.equal(pickedGroup, "chest", `${engineName}: touch did not select chest (raycast=${JSON.stringify(raycastAtChest)}, target=${targetAtChest})`);

    // The mobile profile provides trusted touch taps; mouse drag probes the same canvas orbit controls.
    const canvas = page.locator("canvas").first();
    const canvasBounds = await canvas.boundingBox();
    assert.ok(canvasBounds, `${engineName}: canvas has no bounds`);
    await page.mouse.move(canvasBounds.x + canvasBounds.width * 0.65, canvasBounds.y + canvasBounds.height * 0.50);
    await page.mouse.down();
    await page.mouse.move(canvasBounds.x + canvasBounds.width * 0.72, canvasBounds.y + canvasBounds.height * 0.55, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(350);
    const rotatedCamera = await page.evaluate(() => window.__bodycastBodyMapDebug.getCameraPosition());
    await page.screenshot({ path: resolve(outputDir, `${engineName}-scene-first-load.png`), fullPage: true });
    await page.getByRole("button", { name: "Завершити запуск" }).tap();
    await page.waitForURL(/qa\/body-map-iphone/, { timeout: 30_000 });
    await page.getByRole("button", { name: "Завершити запуск" }).waitFor({ state: "visible", timeout: 30_000 });
    await awaitScene();
    const allAssets = [...glbRequests];
    const repeatedAssetRequests = allAssets.slice(firstAssetRequests.length);
    assert.ok(repeatedAssetRequests.length > 0, `${engineName}: repeat load did not request the GLB through the browser cache`);
    const repeatCamera = await page.evaluate(() => window.__bodycastBodyMapDebug.getCameraPosition());
    const secondPoint = await page.evaluate(() => window.__bodycastBodyMapDebug.getPickCandidates().find((item) => item.groupId === "chest"));
    await page.touchscreen.tap(Math.round(secondPoint.x), Math.round(secondPoint.y));
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Завершити запуск" }).tap();
    await page.getByRole("heading", { name: "Тестування завершено" }).waitFor({ state: "visible", timeout: 30_000 });
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Завантажити звіт JSON" }).tap();
    const download = await downloadPromise;
    const reportPath = resolve(outputDir, `${engineName}-report.json`);
    await download.saveAs(reportPath);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.runs.length, 2);
    assert.deepEqual(report.runs.map((run) => run.mode), ["first-load", "repeat-load"]);
    assert.ok(report.runs.every((run) => run.cacheCondition === "unverified"));
    assert.equal(report.cacheComparison.sameVersionedAssetPaths, true, `${engineName}: versioned asset path changed between sequence stages`);
    assert.ok(report.runs.every((run) => run.interactions.some((interaction) => interaction.pointerType === "touch")), `${engineName}: touch interaction was not captured`);

    const loadErrorPage = await context.newPage();
    const loadErrors = [];
    loadErrorPage.on("requestfailed", (request) => { if (/\.glb(?:$|[?#])/i.test(request.url())) loadErrors.push(request.failure()?.errorText ?? "failed"); });
    loadErrorPage.on("dialog", (dialog) => dialog.accept());
    await loadErrorPage.route(/\.glb(?:$|[?#])/, (requestRoute) => requestRoute.abort());
    await loadErrorPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await loadErrorPage.getByRole("button", { name: "Почати тестування" }).tap();
    await page.waitForTimeout(100);
    await loadErrorPage.waitForTimeout(4000);
    assert.ok(loadErrors.length > 0, `${engineName}: synthetic failed GLB request was not observed`);
    await loadErrorPage.getByRole("button", { name: "Завершити запуск" }).tap();
    await loadErrorPage.getByRole("heading", { name: "Потрібен повторний запуск" }).waitFor({ state: "visible", timeout: 15_000 });
    await loadErrorPage.getByRole("button", { name: "Почати знову" }).tap();
    await loadErrorPage.getByRole("button", { name: "Почати тестування" }).waitFor({ state: "visible" });
    await loadErrorPage.screenshot({ path: resolve(outputDir, `${engineName}-load-error-retry.png`), fullPage: true });

    results.push({
      engine: engineName,
      version: browser.version(),
      viewport: { width: 390, height: 844 },
      routeStatus: route.status(),
      responsiveWelcome: responsiveChecks,
      modelRequestsBeforeStart: 0,
      firstLoadRequestCount: firstAssetRequests.length,
      repeatLoadRequestCount: repeatedAssetRequests.length,
      selectedMuscleByTouch: "chest",
      cameraChangeAfterMobileViewportMouseDrag: Number(Math.sqrt(firstCamera.reduce((sum, item, index) => sum + ((rotatedCamera[index] ?? 0) - item) ** 2, 0)).toFixed(5)),
      repeatCamera: repeatCamera.map((value) => Number(value.toFixed(4))),
      reportDownload: reportPath,
      reportCacheComparison: report.cacheComparison,
      failedGlbRequestObserved: true,
      retryReturnedToStart: true,
      emulationLimit: "Playwright mobile WebKit is touch emulation, not a physical iPhone; its public touchscreen API does not expose a trusted two-finger pinch gesture. The orbit drag probe uses Playwright mouse input in the mobile viewport.",
      errors,
    });
    await context.close();
  } finally {
    await browser.close();
  }
}

await writeFile(resolve(outputDir, "report.json"), `${JSON.stringify({ status: "passed", baseUrl, results }, null, 2)}\n`, { flag: "wx" });
console.log(JSON.stringify({ status: "passed", outputDir, results }, null, 2));
