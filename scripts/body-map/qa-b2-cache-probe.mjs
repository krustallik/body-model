import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";

const baseUrl = process.env.BODY_MAP_QA_URL ?? "http://127.0.0.1:3337/qa/body-map-iphone";
const suppliedGlbUrl = process.env.BODY_MAP_QA_GLB_URL;
if (!suppliedGlbUrl) throw new Error("Set BODY_MAP_QA_GLB_URL to the exact versioned public GLB URL.");
const glbUrl = new URL(suppliedGlbUrl, baseUrl);
assert.equal(glbUrl.origin, new URL(baseUrl).origin, "The cache probe requires a same-origin GLB URL.");
const outputDir = resolve(process.env.BODY_MAP_QA_OUTPUT ?? `artifacts/b2-cache-probe-${new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-")}`);
await mkdir(outputDir, { recursive: false });

function withFreshRunKey(href) {
  const url = new URL(href);
  url.searchParams.set("qaRun", randomBytes(16).toString("hex"));
  return url.href;
}

async function fetchEvidence(page, url) {
  return page.evaluate(async (href) => {
    const before = performance.getEntriesByName(href).length;
    const response = await fetch(href, { cache: "default" });
    const body = await response.arrayBuffer();
    const entry = performance.getEntriesByName(href).slice(before).at(-1);
    return {
      requestCacheMode: "default",
      status: response.status,
      responseBytesRead: body.byteLength,
      headers: {
        cacheControl: response.headers.get("cache-control"),
        etag: response.headers.get("etag"),
        vary: response.headers.get("vary"),
        contentLength: response.headers.get("content-length"),
        age: response.headers.get("age"),
        cacheStatus: response.headers.get("cache-status"),
        xCache: response.headers.get("x-cache"),
      },
      resourceTiming: entry ? {
        transferSize: Number.isFinite(entry.transferSize) ? entry.transferSize : null,
        encodedBodySize: Number.isFinite(entry.encodedBodySize) ? entry.encodedBodySize : null,
        decodedBodySize: Number.isFinite(entry.decodedBodySize) ? entry.decodedBodySize : null,
        durationMs: Number(entry.duration.toFixed(2)),
        deliveryType: entry.deliveryType ?? null,
      } : null,
    };
  }, url);
}

const results = [];
for (const [engineName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch({ headless: true, ...(engineName === "chromium" ? { args: ["--enable-webgl", "--ignore-gpu-blocklist"] } : {}) });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    const smallAssetCandidate = await page.evaluate(() => performance.getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((href) => {
        const url = new URL(href);
        return url.origin === location.origin && url.pathname.startsWith("/_next/static/") && /\.js$/.test(url.pathname);
      }) ?? null);
    if (!smallAssetCandidate) throw new Error(`${engineName}: no loaded same-origin Next static JavaScript chunk found`);
    const smallUrl = withFreshRunKey(smallAssetCandidate);
    const keyedGlbUrl = withFreshRunKey(glbUrl.href);
    const observedUrls = new Set([smallUrl, keyedGlbUrl]);
    const requestEvidence = [];
    page.on("request", (request) => {
      if (!observedUrls.has(request.url())) return;
      const headers = request.headers();
      requestEvidence.push({
        url: request.url(),
        method: request.method(),
        requestCacheMode: "default (set by probe fetch)",
        cacheControl: headers["cache-control"] ?? null,
        pragma: headers.pragma ?? null,
        ifNoneMatch: headers["if-none-match"] ?? null,
        ifModifiedSince: headers["if-modified-since"] ?? null,
      });
    });
    const smallAsset = { url: smallUrl, first: await fetchEvidence(page, smallUrl), repeat: await fetchEvidence(page, smallUrl) };
    const largeGlb = { url: keyedGlbUrl, first: await fetchEvidence(page, keyedGlbUrl), repeat: await fetchEvidence(page, keyedGlbUrl) };
    results.push({ engine: engineName, browserVersion: browser.version(), cacheReset: false, requestRouting: false, smallAsset, largeGlb, requestEvidence });
    await context.close();
  } finally {
    await browser.close();
  }
}

const report = {
  schemaVersion: 1,
  reportType: "bodycast-b2-browser-cache-probe",
  testedAt: new Date().toISOString(),
  baseUrl,
  method: "Two ordinary same-origin fetch(url, {cache: 'default'}) calls per fresh QA key in the same context; no request routing and no manual cache reset.",
  limitations: [
    "Resource Timing transfer bytes show whether the browser reports an HTTP transfer; they do not prove a CDN cache hit or miss.",
    "Playwright Chromium and WebKit are automated browser engines, not physical iPhone Safari or production CDN edge locations.",
  ],
  results,
};
await writeFile(resolve(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
console.log(JSON.stringify({ outputDir, results }, null, 2));
