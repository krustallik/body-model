# BodyCast project overview

This note describes the architecture visible in the current repository. It is an implementation overview, not a production topology guarantee.

## Request and data flow

```mermaid
flowchart LR
  browser[Browser UI]
  shortcut[Apple Shortcut / sync client]
  brevo[Brevo transactional email]

  subgraph next[Next.js App Router]
    pages[Server and client pages]
    routes[Route handlers]
    auth[Auth and profile resolution]
    services[Feature services]
    repos[Repositories and Prisma Client]
  end

  subgraph db[PostgreSQL]
    sources[Health, workouts, training, profile inputs]
    queues[Durable refresh jobs and source-change records]
    derived[Model, Unified, and Active Energy results]
  end

  browser --> pages
  pages --> routes
  shortcut --> routes
  routes --> auth
  auth --> services
  services --> repos
  repos --> sources
  sources --> queues
  queues --> services
  services --> derived
  derived --> repos
  repos --> routes
  routes --> pages
  auth -. OTP messages .-> brevo
```

### Main boundaries

- **UI and HTTP:** `src/app/` contains pages and route handlers. The UI calls the same application APIs used by sync clients where their contracts overlap.
- **Identity and scope:** Auth resolves a verified session or a profile-scoped API key to a Profile principal. Feature routes then pass the resolved profile scope into services and repositories.
- **Feature modules:** `src/modules/` separates health ingestion, training, active energy, model calculations, forecasts, goal planning, diagnostics, and profile behavior.
- **Persistence:** Prisma maps PostgreSQL records. Source records, durable work queues, and versioned calculated outputs have separate roles in the schema.
- **Email:** Better Auth OTP messages are sent through the configured transactional email provider. Provider configuration is independent from local database setup.

### Feature responsibility map

Use the existing feature modules as the home for new behavior. A route or component should adapt HTTP/UI state to a module contract; it should not reimplement persistence, calculations, source invalidation, or data-selection rules.

| Area | UI and HTTP entry points | Domain, persistence, and async ownership | Contract and test locations |
| --- | --- | --- | --- |
| Training sessions and programs | `src/app/training/`; `src/app/api/v1/training/**` | Validation and orchestration in `src/modules/training/training.schema.ts`, `training.set-validation.ts`, and `training.service.ts`; most feature reads/writes are in `training.repository.ts`. Stepper reconciliation HTTP use cases are composed in `stepper-reconciliation-action.service.ts`; persistence and profile-locked reconciliation transitions live in `stepper-reconciliation.service.ts`. Existing service seams also open write transactions and directly read profile `ModelEpisode` calendar data (`trainingModelDate` helpers) and `PhysiologyV7Lifecycle` publication status (`unifiedPublicationStatus`). Training source mutations that require derived Training/model refresh enqueue evidence through `training-refresh-queue.ts`; `training-refresh-worker.ts` owns durable generation work and publication. LIVE session inactivity expiry is polled by this same production worker and finalized through `TrainingService`/`TrainingRepository` under existing profile locks; it adds no timer schema or separate scheduler. A `finalizeAt` accounting write skips the ordinary snapshot fast-path lock probe so the latest-set recheck, snapshot/status transition, invalidation, and idempotency write share the final profile-locked transaction; stale candidate changes abort safely. Stepper reconciliation is a separate Activity invalidation path: the core service invalidates affected workout energy, and its action service records shadows and publishes Active Energy. | `src/modules/training/training.types.ts`, versioned snapshots in `persisted-load-accounting-v1.ts` and `load-accounting-v1.ts`; focused suites are `tests/training-*.test.ts`, `tests/stepper-reconciliation-*.test.ts`, and `tests/integration/training-*.integration.test.ts`. UI ownership: `training-exercise-workspace.tsx` owns focused exercise drafts, historical/current set-copy mapping, and navigation; `training-exercise-pane.tsx` renders set entry and swipe actions; `program-editor.tsx` owns program-entry drafts. Planned-set text stays a transient string so users can clear and replace it; validate an integer from 1–50 on add/save, and never coerce a blank draft to persisted zero. Free workouts retain `plannedSets: 0` as no-target state; the session edit UI keeps that count disabled. A tapped set in the active exercise copies into the draft without persistence; successful inline edit collapses only the edited swipe card. Training UI must not expose manual `restBeforeSeconds`; preserve legacy/API values by omitting the property from unrelated writes. A pace statistic uses only valid LIVE set `completedAt` values and may include rest/logging delay, so it is not set duration. The server schema/service remains authoritative. Focused UI regressions include `tests/training-program-editor-set-count.test.tsx`, `tests/training-live-session-ui.test.tsx`, and `tests/training-session-edit-pager-ui.test.tsx`. Authenticated browser-to-Next.js-to-PostgreSQL evidence lives in `tests/integration/training-manual-retrospective-browser.integration.test.ts`; it is synthetic-profile guarded and runs in CI's Auth PostgreSQL job after Chromium install, outside generic integration shards. |
| 3D BodyMap | `/body-map` page in `src/app/body-map/`; presentation and persistent scene composition in `src/components/body-map/body-map-experience.tsx`; analytics inspector in `body-map-training-analytics-panel.tsx`; profile-scoped endpoint `/api/v1/training/body-map/analytics`. The owner-facing iPhone QA harness is `/qa/body-map-iphone`, hidden unless `BODYCAST_B2_IPHONE_QA_ENABLED=1`. The proxy allows that exact page only when the flag is exactly `1`; its UI/API analytics requests remain independently authenticated and profile-scoped. The public static asset exceptions are limited to the exact queryless v3 manifest GET and requests for any single-segment `.glb` filename under the v3 path when exactly one lowercase 64-hex SHA-256 `v` query is present; the GLB filename is not allowlisted. UI/measurement capture lives in `src/components/body-map/b2-iphone-qa-harness.tsx` and pure report sanitization/statistics in `src/modules/body-map/b2-iphone-qa-report.ts`. | Taxonomy and group semantics are in `src/modules/training/body-map-catalog-v2.ts`; exercise-to-anatomy evidence and resolution are in `exercise-anatomy-mapping-v3.ts` and `resolve-body-map-exercise-mapping-v3.ts`; analytics calculation and repository are `body-map-training-analytics-v1.ts` and `body-map-training-analytics.repository.ts`. B1 logged-performance projection remains in `body-map-training-analytics-v1.ts` and `body-map-training-performance-v1.ts`; the shared pure adjacent-completion interval helper is `session-pace.ts`. B1 reads pace timestamps only from set `completedAt` when `entryMode` is `LIVE`; non-LIVE/retrospective sessions and missing or insufficient timestamps produce unavailable context, never zero or inferred timestamps. `restBeforeSeconds` remains recorded context, not set-pair eligibility evidence; retain the existing RIR, variant/load, order/planning, preceding-sequence, lighter-session, coverage, and time-span gates. | URL state and analytics DTOs are versioned contracts under `src/modules/training/body-map-*.ts` and `training-analytics-contracts.ts`. B1 adds optional v1 `paceComparisons` context without a contract-version change; it reports first-half-to-first-half and second-half-to-second-half means with interval counts and within-session change, and does not affect performance scoring. The analytics panel labels intervals as pace context that may include execution, rest, and logging delay; they are not set duration or a strength outcome. Keep mappings, taxonomy, recorded exposure, and physiology out of presentation code. Versioned GLB immutable headers are configured in `next.config.ts` only when `v` is a lowercase 64-hex digest; the manifest adapter fetches mutable metadata without cache. The existing HTTP cache remains the only browser asset cache layer. A 2026-12-05 optimized local production reproduction in persistent Chromium loaded the exact same versioned GLB URL (same digest and `qaRun`) through the actual GLTF loader: the first request transferred 18,717,389 bytes; repeat after document reload had `transferSize=0`, Resource Timing `deliveryType=cache`, and CDP `fromDiskCache=true` with zero encoded bytes. The paired harness uses fresh nonpersistent Playwright contexts; repeat requests there transferred 18,717,389 bytes in Chromium and WebKit, so this measures those contexts and does not establish warm-cache behavior in persistent user profiles. Validate warm reuse with a persistent profile. Local Chromium evidence is not physical iPhone/Safari or CDN evidence; production browser/CDN cache behavior remains unknown, and no CDN hit/miss is inferred. The synthetic B1 pace-browser runner is `scripts/qa/body-map-training-analytics-pace-browser.ts`; it uses pace fixtures and mocked APIs. The iPhone QA workflow is one explicit start button, no model request before start, then automatic first/repeat runs with the same URL and fresh per-workflow `qaRun` key; it has no manual cache-clear step. Its JSON report is built in `src/components/body-map/b2-iphone-qa-harness.tsx` through `src/modules/body-map/b2-iphone-qa-report.ts`, strips origin/query/fragment from unrelated resources, and marks absent browser metrics unavailable. Browser-reported environment and build-provided SHA are context only and do not attest physical device/build identity. Focused suites use `tests/body-map-*.test.ts` and `tests/body-map-*.test.tsx`; B1 pace regressions also live in `tests/session-pace.test.ts`, `tests/body-map-training-analytics-pace-v1.test.ts`, and `tests/body-map-training-analytics-pace-panel.test.tsx`. |
| Body-composition references | `/api/v1/profile/body-composition-reference-measurements` authenticates and resolves the profile principal; clients cannot choose `profileId`. The route delegates to `src/modules/body-composition/`. | `reference-measurement.schema.ts` owns strict validation; `reference-measurement.repository.ts` persists immutable rows scoped by the authenticated profile FK. The measured report values are `weightKg` and `bodyFatPercent`; `fatMassKg` and `fatFreeMassKg` are derived in `reference-measurement.adapter.ts`, with no independently propagated uncertainty. Optional standard deviations are `weightUncertaintyKg` and `bodyFatUncertaintyPercentagePoints`; only documented numeric evidence may populate them, otherwise both are `null` with basis `unquantified`. `bodyCompositionReferencesAsOf` exposes a row to a model-day snapshot only when `measuredOn` is on or before that local calendar date and `enteredAt` is before that local day's exclusive end cutoff. `src/modules/model-episodes/physiology-v7-runtime.repository.ts` carries this provenance into versioned V7 day observations. | `src/model/body-composition/noisy-reference.ts` is the model-facing contract. Existing quantified records remain readable; a null uncertainty is unknown, never zero or an implicit bound. A V7 snapshot records the reference as-of its measurement date and entry time, so later-entered/backdated reports do not rewrite what an earlier snapshot knew. No validated InBody 580 error distribution is currently available; do not transfer coefficients from InBody 770 or infer error from display resolution/correlation. The active model formulas do not consume these references: the snapshot is provenance/context only. Preserve raw daily health rows and previous snapshots; never treat report weight as a daily scale observation or apply a numerical correction without a versioned evidence-backed contract. Tests: `tests/body-composition-reference-*.test.ts`, `tests/physiology-v7-runtime-repository.test.ts`, and `tests/integration/body-composition-reference.integration.test.ts`. |
| History | `/history` in `src/app/history/`; `/api/v1/history` and `/api/v1/history/chart`. | Day-key union and pagination belong to `src/modules/days/training-day-fact.ts`, `training-day-fact.repository.ts`, and `history-pagination.ts`; History routes read through `DailyMetricRepository.historyPage` and `historyChart` in `src/modules/days/day.repository.ts`. Chart range loading remains independent from table-page loading. | Route/query shapes are in `history-page.schema.ts` and existing history API contracts. Regressions live in `tests/history-*.test.ts` and `tests/history-*.test.tsx`. |
| Model, diagnostics, and Active Energy | `/diagnostics`, `/forecast`, `/api/diagnostics`, `/api/forecast/**`, and `/api/v1/model/**`. | Calculation and source-selection rules live under `src/model/` and their owning `src/modules/**` feature modules. `/api/forecast/context` delegates its profile-scoped history, observed-weight, V7, Training-fence, date, and provenance composition to `src/modules/model-forecast/model-forecast.service.ts`; the route resolves auth/locale and maps outcomes to HTTP. `src/modules/training/training-refresh-queue.ts` and `training-refresh-worker.ts` provide the existing Training-owned durable refresh path; profile-scoped model lifecycle/convergence contracts stay with model-episode and activity modules. GET `/api/forecast/action` exposes persisted status plus `manualRecalculationGeneration`, allowing Diagnostics to distinguish a user recalculation from source-only work. The client hides stale diagnostics while a manual generation is pending/ambiguous, then reloads only after completion/currentness checks. Active Energy invalidation, materialization, and publication live under `src/modules/activity/`; canonical event persistence lives in `src/model/activity/active-energy-canonical.repository.ts`. Reuse existing locks, generations, and publication gates instead of adding a parallel queue or worker. | Versioned formulas, provenance, uncertainty, source priority, and historical snapshot contracts are authoritative in their versioned source modules and the linked persistence/runbook documents. Diagnostics UI behavior is covered in `tests/diagnostics-body-composition-card.test.tsx`, route status in `tests/forecast-action-route.test.ts`, and transactional lifecycle in `tests/integration/`. |
| HealthSync and Profile | `/api/v1/health/**`, `/api/v1/profile/**`, `/settings/profile`, and sync routes. | HealthSync validation, services, repositories, and refresh workers are under `src/modules/health/`; profile settings, validation, and persistence are under `src/modules/profile/`. Profile settings should not mutate raw health observations or silently trigger ingestion. | Health and Profile contracts are under their owning modules; regression suites include `tests/health-*.test.ts`, `tests/health-sync-*.test.ts`, and `tests/profile-*.test.ts`. |

### Dependency rules for feature work

- Route handlers authenticate and resolve the profile principal, validate request data with the owning schema, delegate domain decisions to the feature service, then map its result to HTTP. Existing narrow read/CRUD adapters in Profile, History, and BodyMap may call the owning repository directly; avoid adding domain orchestration or persistence rules to routes, and refactor an established direct seam only within a scoped change.
- Training API routes must not import the Prisma client directly. The legacy `/api/v1/training/stepper-reconciliation/reject` route now delegates the profile-scoped rejection, affected-workout lookup, shadow recording, and publication sequence to `stepper-reconciliation-action.service.ts`; the core profile lock and transition remain in `stepper-reconciliation.service.ts`. `/api/v1/training/stepper-reconciliation/confirm` remains the only documented direct-Prisma route debt. `tests/training-route-architecture.test.ts` guards against new direct Prisma imports under `src/app/api/v1/training/**`.
- Services coordinate feature operations and existing transaction boundaries. Repositories own feature reads and persistence; some established service flows open Prisma transactions directly (including Training write orchestration). Preserve those boundaries when working in place, and route new query logic through the owning repository unless a scoped architecture change explicitly moves the transaction seam. UI/client components consume API contracts and do not import Prisma or repositories.
- When a Training source write requires derived Training/model refresh, record source evidence and enqueue invalidation in the same transaction through the existing Training queue API. Stepper reconciliation instead uses the Activity invalidation/publication path described in the Training responsibility map. HealthSync writes use their own existing queue and worker. Each established worker owns its retries, leases, generations, and publication; do not create a second queue for the same source domain.
- Reuse a versioned domain function or adapter before introducing new formulas, DTOs, state fields, caches, or workers. Preserve raw observations and immutable historical snapshots; changes to a versioned contract require an explicit compatibility path and focused tests.
- Put pure calculation and boundary tests beside the owning module's test surface; put PostgreSQL locking, transaction, migration, and race assertions in opt-in isolated integration tests. Keep test helpers from reaching production databases.
- Prisma model shape is defined in `prisma/schema.prisma` and its checked-in migration history. Feature repositories are the normal persistence boundary, with documented existing service-transaction seams retained until their scoped refactor. Use [Physiology V7 persistence](physiology-v7-persistence.md) for snapshot/currentness lifecycle and the [Unified V4 rollout](unified-glycogen-v4-rollout.md) for its publication/readiness contract. Versioned source modules remain authoritative for calculation behavior.

**Known existing route seams:** `/api/forecast/action` performs narrow profile-scoped status/current-episode reads in the handler and delegates durable enqueue to the existing `training-refresh-queue.ts` transaction operation. Preserve this contract; any later extraction should move query orchestration into the existing owning module without changing HTTP/auth/error mapping or transaction order. `/api/v1/training/stepper-reconciliation/reject` now delegates its application workflow to the owning Training action service. `/api/v1/training/stepper-reconciliation/confirm` still performs a multi-module workflow and imports Prisma directly; move it into the owning service before extending confirm behavior, preserving profile scope, authorization, error mapping, and publication order. This is existing debt, not a pattern for new APIs.

## Source data and calculated state

The system distinguishes durable user/source observations from outputs that can be rebuilt:

| Layer | Examples | Purpose |
| --- | --- | --- |
| Source observations | Daily health values, timestamped health samples, sync snapshots, workouts, work intervals, training sessions, exercises, sets, and profile inputs | User history and external observations that calculations consume |
| Durable coordination | Health and Training refresh jobs, source-change records, publication blocks, generation markers | Track required work and prevent stale results from appearing current |
| Derived state | Model episode results, persisted Physiology V7 days, Unified state, Active Energy candidates/resolutions, diagnostics, forecast outputs | Calculations and explanations built from source data |

The boundary is deliberate: a missing observation is not silently converted to zero, and a calculated output does not replace its recorded source or provenance. Invalidation and publication generations tie derived data to the inputs and calculation version that produced it.

```mermaid
flowchart TD
  inputs[Health and Training source changes]
  invalidation[Source fingerprints and invalidation]
  jobs[Durable refresh work]
  model[Model episode and V7 rebuild]
  unified[Unified publication]
  energy[Canonical Active Energy resolution]
  readers[History, Training, Diagnostics, Forecast, Goal APIs]

  inputs --> invalidation --> jobs
  jobs --> model --> unified
  inputs --> energy
  unified --> readers
  energy --> readers
  model --> readers
```

Specific invalidation rules and persistence contracts are documented in [Physiology V7 persistence](physiology-v7-persistence.md), the [Unified V4 rollout](unified-glycogen-v4-rollout.md), and the [Auth and multi-user plan](auth-multi-user-plan.md).

## Local and production boundaries

- Local development and QA use isolated PostgreSQL databases and synthetic records. The full-site QA seed has a strict database name, host, port, role, and mode guard before it clears its disposable fixture.
- GitHub Actions CI uses isolated PostgreSQL service containers and does not use production credentials.
- Production deployment, schema changes, historical recalculation, and model activation are separate operational workflows. Follow the relevant runbook and authorization gates; do not infer production status from a local preview or CI result.

## Current limitations relevant to evaluation

- Bare local `prisma migrate deploy` still needs the legacy Profile 1 precondition before the Auth migration. Separately, [CI](../../.github/workflows/ci.yml) bootstraps a zero-user schema from the pinned baseline and checks ordinary registration; the owner-gated [production fresh-install path](../development/production-deploy.md#fresh-empty-postgresql-installation) uses that contract but is still awaiting isolated rehearsal and independent acceptance. A developer-facing one-command local empty-database bootstrap is not yet documented.
- The seeded full-site preview creates a complete historical model-episode/V7 fixture, but it does not currently publish the Unified model state needed for a forecast calculation. Forecast and Goal routes therefore report `initial-state-unavailable` in this local fixture.
- The checked-in screenshot helper performs initial API requests without forwarding an authenticated session cookie. Screenshots in the README were captured with a temporary local session against the isolated synthetic database; the helper still needs an Auth-aware preflight before it is a reproducible one-command capture flow.

## BodyMap runtime QA and preparation

`src/components/body-map/body-map-experience.tsx` owns the interactive 3D scene, pointer picking, camera focus, mesh presentation, and runtime frame/object counters. The isolated owner QA page at `/qa/body-map-iphone` is mounted only behind exact `BODYCAST_B2_IPHONE_QA_ENABLED=1`; `b2-iphone-qa-harness.tsx` owns its one-button lifecycle and browser capture, while `b2-iphone-qa-report.ts` owns sanitization and evidence classification. The page must not mount the BodyMap or request its GLB before Start. Reuse the versioned public GLB URL for the automatic repeat; never represent a network transfer as proof of cache miss or CDN state. Missing browser/GPU memory metrics stay unavailable.

Candidate `341cea74` skips BVH construction only for the 38 default-hidden context IDs and always-excluded silhouette; visible context and selectable meshes remain accelerated so raycast occlusion and context feedback are preserved. A focused Luna Maximum audit passed. Local mobile emulation still shows a several-hundred-millisecond synchronous BVH preparation task, so this is not physical-device tap evidence. The latest candidate `a7143c82` adds short-landscape viewer sizing, measured pre-Start GLB request counts, and projected model-bounds containment assertions. Chromium and Playwright WebKit passed five fresh contexts (360×844, 390×844, 844×390, 768×844, 1280×844), model selection, orbit/pinch, synthetic failure/retry/restart, and JSON report download. A focused Luna Maximum re-audit passed the landscape and request-count findings. Build identity remains unverified. WebKit dynamic-resize screenshot pixels are unavailable despite a healthy GL context and advancing R3F frames. Repeat-load acceptance remains blocked because each engine transferred the complete ~18.7 MB GLB again at the same versioned URL; no cache hit, miss, or CDN behavior is claimed. Physical iPhone Safari behavior and device frame/memory measurements remain unverified. Assets, taxonomy, analytics, physiology, and persistence contracts remain unchanged.
