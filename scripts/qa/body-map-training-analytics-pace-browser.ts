import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { makeBodyMapPaceBrowserFixture } from "./body-map-training-analytics-pace-browser-fixture";
import { requireLoopbackHttpOrigin } from "./body-map-training-analytics-pace-browser-origin";

const baseUrl = requireLoopbackHttpOrigin(process.env.BODYCAST_QA_BASE_URL ?? "http://127.0.0.1:3000");
const require = createRequire(`${process.cwd()}/package.json`);
const { chromium } = require("playwright") as typeof import("playwright");
const artifactDirectory = join(tmpdir(), "bodycast-body-map-training-analytics-pace-browser");
const analytics = makeBodyMapPaceBrowserFixture();
const failures: string[] = [];
const analyticsRequests: string[] = [];

async function main() {
  await mkdir(artifactDirectory, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "better-auth.session_token", value: "local-qa-only", url: baseUrl }]);
    await context.route("**/api/v1/profile", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ profile: { locale: "en" } }),
    }));
    await context.route("**/api/v1/training/body-map/analytics**", (route) => {
      analyticsRequests.push(route.request().url());
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ analytics }),
      });
    });

    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => failures.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().includes(".glb")) failures.push(message.text());
    });
    page.on("requestfailed", (request) => {
      if (request.url().includes(".glb")
        || (request.url().includes("/api/v1/training/body-map/analytics") && request.failure()?.errorText === "net::ERR_ABORTED")) return;
      failures.push(`${request.url()}: ${request.failure()?.errorText ?? "request failed"}`);
    });
    await page.route("**/*.glb", (route) => route.abort());

    const response = await page.goto(`${baseUrl}/body-map`, { waitUntil: "domcontentloaded" });
    assert.equal(response?.status(), 200, "public Body Map page should load");
    await page.getByTestId("body-map-training-analytics").waitFor({ state: "visible" });
    await page.getByTestId("group-select-chest").click();
    const exerciseList = page.getByTestId("body-map-exercise-list");
    await exerciseList.waitFor({ state: "visible" });
    await exerciseList.locator("summary").first().click();
    const exercise = page.getByTestId("body-map-exercise-progress");
    await exercise.waitFor({ state: "visible" });
    await exercise.locator("summary").click();

    const pace = page.getByRole("region", { name: "Set-completion pace context" });
    await pace.waitFor({ state: "visible" });
    const paceText = await pace.innerText();
    assert.ok(paceText.includes("Set-completion interval context"));
    assert.ok(paceText.includes("Adjacent intervals may include execution, rest, and logging delay."));
    assert.ok(paceText.includes("This is pace context, not set duration or a direct strength outcome."));
    assert.match(paceText, /First half: 60 s \(n=1\); second: 120 s \(n=1\)/);
    assert.match(paceText, /Mean change: first half \+60 s; second half \+60 s\./);
    assert.match(paceText, /Unavailable: too few valid intervals between set completions\./);
    assert.match(paceText, /Half-to-half comparison is unavailable unless both sessions have sufficient timestamps\./);

    const responsive = [];
    for (const width of [360, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const dimensions = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        analyticsWidth: document.querySelector<HTMLElement>('[data-testid="body-map-training-analytics"]')?.getBoundingClientRect().width ?? 0,
      }));
      assert.ok(dimensions.documentWidth <= width + 1, `page overflows horizontally at ${width}px`);
      assert.ok(dimensions.analyticsWidth <= width + 1, `analytics panel exceeds viewport at ${width}px`);
      responsive.push(dimensions);
      await page.screenshot({ path: resolve(artifactDirectory, `pace-context-${width}.png`), fullPage: true });
    }

    assert.ok(analyticsRequests.length > 0, "synthetic analytics response should be requested");
    assert.deepEqual(failures, [], "browser should have no unexpected runtime or network errors");
    console.log(JSON.stringify({
      status: "PASS",
      route: "/body-map",
      auth: "synthetic session cookie supplied; authorization is not tested; profile and analytics APIs mocked",
      database: "not used",
      pace: "completion intervals described as pace context; rest/logging-delay and non-strength caveats visible",
      responsive,
      screenshots: [360, 390, 768, 1280].map((width) => resolve(artifactDirectory, `pace-context-${width}.png`)),
    }, null, 2));
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
