# Body Map BVH candidate filter comparison

Candidate: `c0928de8dbd24eeaf1c46b94bfcd755e50c7a236` plus the uncommitted BVH-candidate filter in this isolated worktree. Measurements use the optimized local standalone build and the same synthetic Chromium/Playwright WebKit QA flow. This is not a physical iPhone test.

## Filtered geometry

The GLB contains 152 selectable geometries, 185 visible-context geometries, and 40 primitive geometries belonging to 38 manifest `defaultHiddenContextMeshIds` plus the body-silhouette mesh. Across every valid display mode, the 38 IDs have no supported-region mapping and remain hidden via `bodycastDefaultHiddenContext`; the silhouette is always excluded by `isMusclePickTarget`. The pointer path raycasts all other visible meshes, including context geometry, to preserve occlusion and context-hit feedback.

The prepass collects raycast-eligible geometries across all mesh references before building trees. If a geometry is shared by any eligible mesh reference, it remains in the BVH set even if another reference is hidden. In this asset, the selectable/context/never-picked mesh index sets are disjoint. Camera bounds and highlighting are unchanged and do not read `boundsTree`.

## Timing

Per-geometry timing from the unfiltered run found 377 BVH builds. The never-picked subset cost 93.4 ms in Chromium and 72.0 ms in WebKit. Its largest single build was the body silhouette (`bp3d-v4-context-skin-shell`, 177,426 triangles): 54.5 ms in Chromium and 43.0 ms in WebKit.

| Engine | Total model-preparation metric, before → after | First ready after navigation, before → after | Long Task entries, before → after | Longest entry, before → after |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 579.2 → 492.1 ms (-87.1 ms) | 4,899.4 → 4,894.5 ms | 62 → 63 | 581 → 494 ms |
| Playwright WebKit | 476.0 → 415.0 ms (-61.0 ms) | 3,897 → 3,878 ms | 0 → 0 | unavailable |

`bvhInitializationMs` is the renderer's existing inclusive model-preparation measurement; it includes scene cloning and material work as well as BVH construction. The separate per-geometry run measured the BVH subset directly. First-ready time and Long Task count are noisy in this single paired run; the consistent signal is reduced model-preparation time and a shorter maximum Chromium Long Task.

## QA outcome

A follow-up runner separates responsive viewport acceptance from dynamic resize. It loads the scenes in fresh contexts at 360×844, 390×844, 844×390, 768×844, and 1280×844; all five compositor captures pass in both Chromium and Playwright WebKit. Touch chest picking, orbit and pinch, synthetic GLB failure/retry, and JSON report download pass in their own unchanged 390×844 interaction context in both engines with zero unexpected errors.

A separate dynamic-resize probe remains visible in Chromium. Playwright WebKit becomes compositor-blank after resizing even though its WebGL context is not lost and R3F frames and draw calls continue. The runner classifies only this healthy-renderer WebKit case as `unavailable`, not a BodyMap failure. This does not establish physical iPhone Safari behavior; device testing remains necessary.

Browser-cache acceptance remains blocked in both engines: the identical versioned GLB URL returns HTTP 200 and transfers its ~18.7 MB body on the repeat request despite immutable cache headers. This standalone local server result does not establish CDN state. Full response evidence is in the paired Chromium/WebKit report files.

Raw values used in the comparison table, including each observed Long Task duration and source run paths, are saved in [`paired-timing-values.json`](./paired-timing-values.json). Updated viewport and cache evidence is in [`fresh-context-followup-r2-20261204/report.md`](./fresh-context-followup-r2-20261204/report.md) and its paired JSON/screenshot artifacts.
