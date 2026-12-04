# B2 fresh-context viewport and cache follow-up

Candidate: `fa9b41290628d0b4e394f5024ab2fa8e7cd53b24`. Standalone local build, Playwright Chromium and WebKit; no production DB or personal data. This report does not represent a physical iPhone or CDN test.

## Responsive and interaction results

Viewport scenes were each loaded in a fresh browser context with no viewport changes after Body Map Start. The pick/orbit/pinch/retry/JSON-download workflow stayed in its own 390×844 context. The separate dynamic-resize probe is diagnostic only.

| Engine | 360×844 | 390×844 | 844×390 | 768×844 | 1280×844 | Dynamic resize | Interaction | Cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| chromium | passed | passed | passed | passed | passed | passed | passed | blocked |
| webkit | passed | passed | passed | passed | passed | unavailable | passed | blocked |

Fresh-context compositor output passed at all five sizes on both engines. In the separate dynamic probe, Chromium stayed visible. WebKit compositor output became blank after dynamic resizing, but its context remained active and its R3F frames advanced 66→71 with 337 draw calls; this is classified `unavailable` for Playwright WebKit emulation, not as a BodyMap failure. The evidence supports a harness limitation only; physical Safari remains untested.

Touch chest picking, orbit and pinch passed on both engines. Synthetic GLB failure/retry returned to a successful fresh load, JSON report download passed, and the interaction flow had zero unexpected page/console/request errors.

## Browser-cache evidence

Both engines used the same exact versioned GLB URL and QA key between first and repeat load, with no route interception for the GLB and no manual cache clearing. Both first and repeat responses were HTTP 200 with `Cache-Control: public, max-age=31536000, immutable`, the same weak ETag `W/"16511a8-1a242aea455"`, `Last-Modified: Fri, 04 Dec 2026 20:11:11 GMT`, `Vary: Accept-Encoding`, and no Age, X-Cache, Cache-Status, or Content-Length. No service worker served either response. Playwright does not expose Fetch Request `cache` mode; its request-header API showed no cache directives or conditional validators.

| Engine | first transferSize / body | repeat transferSize / body | Acceptance |
| --- | ---: | ---: | --- |
| chromium | 18717389 / 18717089 bytes | 18717389 / 18717089 bytes | blocked |
| webkit | 18717389 / 18717089 bytes | 18717389 / 18717089 bytes | blocked |

The browser cache acceptance remains **blocked**: each repeat fetched and transferred the full ~18.7 MB body despite immutable response headers. This standalone local server evidence does not establish CDN state.

## Reproduction artifacts

- `report.json`: paired workflow results and runtime assertions.
- `chromium-report.json`, `webkit-report.json`: exported in-app QA reports with Resource Timing.
- `chromium-` / `webkit-scene-fresh-*`: compositor captures for each viewport.
- `chromium-` / `webkit-dynamic-resize-*`: separate dynamic resize captures and before/after renderer data.
- `../paired-timing-values.json`: exact raw BVH, ready-time and Long Task values used in the comparison table.




Fresh-context scene captures:

- Chromium: `chromium-scene-fresh-portrait-360.png`, `chromium-scene-fresh-portrait-390.png`, `chromium-scene-fresh-landscape-844x390.png`, `chromium-scene-fresh-tablet-768.png`, `chromium-scene-fresh-desktop-1280.png`.
- Playwright WebKit: `webkit-scene-fresh-portrait-360.png`, `webkit-scene-fresh-portrait-390.png`, `webkit-scene-fresh-landscape-844x390.png`, `webkit-scene-fresh-tablet-768.png`, `webkit-scene-fresh-desktop-1280.png`.
- Dynamic comparison: `chromium-dynamic-resize-before.png`, `chromium-dynamic-resize-after.png`, `webkit-dynamic-resize-before.png`, `webkit-dynamic-resize-after.png`.
