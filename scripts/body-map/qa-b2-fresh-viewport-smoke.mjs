import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { chromium, webkit } from "playwright";

const baseUrl = process.env.BODY_MAP_QA_URL ?? "http://127.0.0.1:3337/qa/body-map-iphone";
const outputDir = resolve(process.env.BODY_MAP_QA_OUTPUT ?? `artifacts/b2-fresh-viewport-smoke-${new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-")}`);
const analyticsFixture = {
  contract: "body-map-training-analytics-v1",
  contractVersion: 1,
  months: 1,
  generatedAt: "2026-12-04T00:00:00.000Z",
  status: "unavailable",
  groups: [],
};
const viewportCases = [
  { name: "portrait-360", width: 360, height: 844, mobile: true },
  { name: "portrait-390", width: 390, height: 844, mobile: true },
  { name: "landscape-844x390", width: 844, height: 390, mobile: true },
  { name: "tablet-768", width: 768, height: 844, mobile: false },
  { name: "desktop-1280", width: 1280, height: 844, mobile: false },
];
await mkdir(outputDir, { recursive: false });

async function captureVisibleRender(page, name) {
  const clip = await page.locator("canvas").first().evaluate(async (canvas) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = canvas.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, drawingWidth: canvas.width, drawingHeight: canvas.height };
  });
  if (!clip.width || !clip.height || !clip.drawingWidth || !clip.drawingHeight) return { status: "unavailable", reason: "canvas has no visible drawing surface", clip };
  const screenshotPath = resolve(outputDir, name);
  const screenshot = await page.screenshot({ path: screenshotPath, clip });
  const { data, info } = await sharp(screenshot).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sampled = 0;
  let highContrast = 0;
  const colors = new Set();
  for (let index = 0; index < data.length; index += 12) {
    const red = data[index] ?? 0;
    const green = data[index + 1] ?? 0;
    const blue = data[index + 2] ?? 0;
    sampled += 1;
    if (Math.max(red, green, blue) > 80) highContrast += 1;
    colors.add(`${red >> 3}:${green >> 3}:${blue >> 3}`);
  }
  const highContrastPixelRatio = Number((highContrast / Math.max(sampled, 1)).toFixed(4));
  const status = highContrastPixelRatio > 0.02 && colors.size > 48 ? "visible" : "blank";
  return {
    status,
    captureMethod: "page-compositor-clip-after-two-animation-frames",
    screenshotPath,
    width: info.width,
    height: info.height,
    sampledPixelCount: sampled,
    highContrastPixelRatio,
    distinctSampledColors: colors.size,
  };
}

const results = [];
for (const [engineName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch({ headless: true, ...(engineName === "chromium" ? { args: ["--enable-webgl", "--ignore-gpu-blocklist"] } : {}) });
  try {
    for (const viewportCase of viewportCases) {
      const { name, width, height, mobile } = viewportCase;
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        isMobile: mobile,
        hasTouch: mobile || width <= 768,
      });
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
      const page = await context.newPage();
      const glbResponses = [];
      page.on("response", (response) => {
        if (!/\.glb(?:$|[?#])/i.test(response.url())) return;
        void response.allHeaders().then((headers) => glbResponses.push({
          status: response.status(),
          cacheControl: headers["cache-control"] ?? null,
          age: headers.age ?? null,
          cacheStatus: headers["cache-status"] ?? null,
          xCache: headers["x-cache"] ?? null,
          fromServiceWorker: response.fromServiceWorker(),
        }));
      });
      const route = await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      assert.equal(route?.status(), 200, `${engineName} ${name} QA route did not return 200`);
      const viewportBeforeStart = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth }));
      assert.deepEqual(viewportBeforeStart, { width, height, scrollWidth: width });
      const startButton = page.getByRole("button", { name: "Почати тестування" });
      if (mobile || width <= 768) await startButton.tap();
      else await startButton.click();
      await page.waitForFunction(() => {
        const viewport = document.querySelector('[data-testid="glb-viewport"]');
        return viewport?.getAttribute("data-renderer-available") === "true"
          && Number(viewport.getAttribute("data-scene-mesh-count")) > 0
          && viewport.getAttribute("data-focus-ready") === "true"
          && typeof window.__bodycastBodyMapDebug?.getCameraPosition === "function";
      }, undefined, { timeout: 95_000 });
      await page.waitForTimeout(120);
      const render = await captureVisibleRender(page, `${engineName}-${name}-fresh-first-render.png`);
      const diagnostics = await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        return {
          cameraPosition: window.__bodycastBodyMapDebug.getCameraPosition(),
          cameraTarget: window.__bodycastBodyMapDebug.getCameraTarget(),
          renderer: window.__bodycastBodyMapDebug.getRendererInfo(),
          contextLost: canvas?.getContext("webgl2")?.isContextLost() ?? null,
          canvasLayout: canvas ? { width: canvas.getBoundingClientRect().width, height: canvas.getBoundingClientRect().height } : null,
          viewport: { width: innerWidth, height: innerHeight },
        };
      });
      assert.equal(diagnostics.contextLost, false, `${engineName} ${name} fresh scene lost its WebGL context`);
      assert.ok(diagnostics.renderer.renderedFrames > 0 && diagnostics.renderer.drawCalls > 0, `${engineName} ${name} fresh scene did not render model geometry`);
      assert.equal(diagnostics.cameraPosition.length, 3);
      assert.equal(diagnostics.cameraTarget.length, 3);
      const resourceTiming = await page.evaluate(() => performance.getEntriesByType("resource")
        .filter((entry) => /\.glb(?:$|[?#])/i.test(entry.name))
        .map((entry) => ({
          resourcePath: (() => { const url = new URL(entry.name); return `${url.pathname}?v=${url.searchParams.get("v") ?? ""}&qaRun=${url.searchParams.get("qaRun") ?? ""}`; })(),
          transferSize: Number.isFinite(entry.transferSize) ? entry.transferSize : null,
          encodedBodySize: Number.isFinite(entry.encodedBodySize) ? entry.encodedBodySize : null,
          decodedBodySize: Number.isFinite(entry.decodedBodySize) ? entry.decodedBodySize : null,
          deliveryType: entry.deliveryType ?? null,
        })));
      await page.waitForTimeout(0);
      results.push({ engine: engineName, browserVersion: browser.version(), viewportCase, viewportBeforeStart, routeStatus: route.status(), render, diagnostics, resourceTiming, glbResponses, status: render.status === "visible" ? "passed" : "failed" });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

const status = results.every((result) => result.status === "passed") ? "passed" : "failed";
await writeFile(resolve(outputDir, "report.json"), `${JSON.stringify({ baseUrl, viewportCases, viewportPolicy: "fresh browser context at each portrait, landscape, tablet, and desktop viewport; no setViewportSize after Body Map Start", status, results }, null, 2)}\n`, { flag: "wx" });
console.log(JSON.stringify({ outputDir, status, results }, null, 2));
if (status !== "passed") process.exitCode = 1;
