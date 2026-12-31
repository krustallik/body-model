<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# BodyCast agent instructions

Shared project instructions for Cursor, Codex, and other coding agents. Keep this file portable: repository-relative paths only; no machine-specific absolute paths.

## Working mode: simple, minimum checks (owner's pet project)

This is a single-owner pet project. Priority: simplicity, minimum checks, one simple flow.

- Keep the plan in the chat. Write a plan file only when a change touches schema, auth, or production.
- Run the test files that cover what you changed, and `npx tsc --noEmit` when types changed. CI runs the full suite.
- Do not add architecture or boundary tests, documentation guards, reviewer passes, or new scripts unless the owner asks.
- A visual change gets one look in a browser at 390 px and 1280 px, with one screenshot in the report.
- Commit and push straight to `main`, with no branch, PR, or worktree, unless the owner asks.
- Finish with a short report: what changed, what you ran and its result, and what you did not run.

Two things are never skipped:
- Back up the database before any schema change, and check the dump with `pg_restore --list`.
- Tooling never deletes user data without an explicit order from the owner.

Everything else in the release path is optional. Production DDL, deploy, replay, and activation still need an explicit order in the chat for each action; a yes to one step does not cover the next. Secrets and credential files are never printed, read, or committed (exception: local test/demo user credentials for local development/QA may be read and shared in chat on request, though still never committed). Applied migrations stay immutable. No force-push or destructive git. Auth stays deny by default. UI deletions keep their confirmation. CI workflows are not changed by this section.

## Architecture

- Next.js App Router, TypeScript, CSS Modules, Prisma/PostgreSQL.
- Prefer server components by default; confine browser state, WebGL, and storage to focused client components.
- Reuse existing API schemas, services, repositories, i18n, date/timezone helpers, and request-race patterns.
- Follow versioned Next docs under `node_modules/next/dist/docs/` for this checkout before changing Next APIs.
- Use `docs/architecture/project-overview.md` for the current route-to-module responsibility map and dependency rules. Extend the owning module instead of adding duplicate domain logic to a page or route.
- For an exercise catalog addition, use `src/modules/training/canonical-exercise-identity.ts` as the stable-key authority; update the picker metadata, coaching copy, image lookup, and V3 anatomy mapping in their existing owners. Preserve historical snapshots through stable-key resolution and verify the selectable BodyMap target with the mapping contract tests. Do not duplicate exercise identity or anatomy rules in UI code.
- Route handlers should resolve the authenticated profile principal, validate with the owning feature schema, delegate domain decisions to its service, and map the result to HTTP. Existing narrow read/CRUD adapters in Profile, History, and BodyMap may call their owning repository directly; preserve those established seams unless a scoped refactor is justified. Repositories own feature reads and persistence; services coordinate application flows and existing transaction orchestration. Where a service currently opens a Prisma transaction directly, preserve that established transaction boundary and avoid adding new direct query logic without a scoped refactor. Client UI must not import Prisma or repository modules.
- **Known Training boundary debt:** `/api/v1/training/stepper-reconciliation/confirm` still imports Prisma and orchestrates a multi-module workflow in the route. Do not copy or extend this pattern; move it into the owning Training service before extending confirm behavior, preserving profile scope, authorization, error mapping, and publication order.
- Keep direct Prisma client imports out of Training route handlers. The rejection route delegates to `stepper-reconciliation-action.service.ts`; confirmation is the sole documented direct-Prisma exception. `tests/training-route-architecture.test.ts` enforces this boundary so new routes delegate through the owning module.
- Training source writes that require Training-derived refresh must record source evidence and enqueue invalidation in the existing transaction through `src/modules/training/training-refresh-queue.ts`; reuse `training-refresh-worker.ts` for durable lease, retry, generation, and publication. Stepper reconciliation uses its scoped Activity path: the core service invalidates affected workout energy and the action service records shadows and publishes Active Energy. Do not route that flow through the Training refresh queue or add a parallel queue/worker without a demonstrated lifecycle gap and scoped plan update.
- One recalculation runs at a time over all profiles. Every claim calls `trainingRefreshIsRunningInTransaction` from `training-refresh-stall.ts` first; a stalled or stopped run frees the queue through its lease.
- LIVE session inactivity expiry reuses the existing production Training refresh worker poll/liveness lifecycle and the profile-locked `TrainingService`/`TrainingRepository` finalizer. For `finalizeAt` accounting, do not add a preliminary fast-path lock probe: it may release the profile lock before the snapshot/status transaction and invert the stale-writer race. Recheck latest set completion and commit snapshot, completion status, invalidation, and idempotency evidence under the same profile lock. Preserve the 30-minute start/completion timestamp semantics, saved-set snapshots, empty-session deletion, and operation idempotency; do not add a separate scheduler, timer field, or hidden completed empty workout. Training entry/edit/copy UI must not expose `restBeforeSeconds`; preserve legacy values by omitting the property from unrelated writes. Any pace statistic is based on valid LIVE `completedAt` observations and may include rest/logging delay, not actual set duration.
- Program planned-set inputs are transient editable strings so a user can clear and replace a number; validate an integer from 1–50 on add/save and never coerce a blank draft to zero. `plannedSets: 0` remains the existing free-workout no-target contract, not an editable planned-set count.
- Diagnostics recalculation must reuse that persisted queue/status contract: distinguish manual recalculation generation from source-only work, preserve publication-currentness checks, and do not display stale diagnostics as current while refresh is pending or ambiguous. Keep request timeouts finite and reconcile an ambiguous submission through persisted status.
- Treat versioned source modules as the authority for formulas, source priority, provenance, uncertainty, taxonomy, mappings, and persisted snapshot meaning. In particular, keep BodyMap presentation separate from `body-map-catalog-v2.ts`, `exercise-anatomy-mapping-v3.ts`, and `body-map-training-analytics-v1.ts`; keep Training load presentation separate from `load-accounting-v1.ts` and `persisted-load-accounting-v1.ts`.
- Add pure behavior tests with the owning module’s focused test suite. Put transaction, locking, migration, and race tests in isolated PostgreSQL integration suites; preserve existing contract tests rather than weakening their assertions.

## Target architecture for new code

These rules apply to code you write now. The migration plan is `docs/architecture/refactoring-master-plan.md`; its target-architecture section defines the layers below. Existing code that breaks these rules is debt, not a template. Do not copy its shape into new files.

Layers, in dependency order:

1. **Domain contracts**: types, schemas, policies, provenance, and versioned formats. Owned by one feature module (`src/modules/<feature>/`) or, for versioned scientific code, by `src/model/<area>/`.
2. **Pure calculation**: deterministic functions with no Prisma, no clock, no network or filesystem I/O, and no hidden mutation. Pass `now`, the timezone, and every other input as parameters.
3. **Persistence**: `*.repository.ts` files hold SQL/Prisma, row locks, snapshot writes, and query mapping. A repository does not decide what a value means; a pure function does.
4. **Orchestration**: `*.service.ts` files hold application flow, the transaction boundary, and the explicit order of dependent jobs, publications, and fences.
5. **Delivery**: `src/app/api/**` route handlers and UI. A route resolves the profile principal, parses input with the feature schema, calls one service, and maps the result to HTTP. It holds no domain rules and no transactions.

Dependency rules:

- `src/model/**` never imports Prisma, App Router code, `src/app`, or feature repositories. Two existing files break this rule and are recorded in the boundary test.
- A feature module does not import another feature's repository. A cross-feature need goes through an exported contract or an injected function. Existing cross-feature repository imports are recorded in the boundary test.
- Do not add an import that closes a runtime cycle. Known cycles are recorded in the boundary test, and that list only shrinks.
- Components do not import Prisma, repositories, or `src/app` route helpers.
- New routes delegate to a service and do not import Prisma or repositories. Routes that already do are recorded in the boundary test; do not add to those lists.
- Do not add an interface, wrapper, or event bus unless it measurably reduces dependency fan-out or test setup.

Where new logic goes:

- Put domain logic in the owning module's pure file, not in a route, page, component, or repository.
- Do not add new responsibilities to a file of 1,000 lines or more. The boundary test records the current size of each such file, and growth fails it. Put new behavior in a new cohesive module and leave only the call in the large file.
- New UI state or request lifecycle goes in a hook or container module. Presentational panels take props and own no server state.
- Do not add another copy of `addCalendarDays`. Use the owning module's existing helper. Consolidating the three existing copies is a separate planned stage (11A).

Versioned contracts:

- A formula, source priority, provenance rule, uncertainty model, taxonomy, mapping, or persisted snapshot meaning changes by adding a new version. Do not edit a shipped version in place, merge versions with similar names, or remove the reader for an old one.

Writes, publication, and workers:

- A sync or a recalculation writes only rows whose content differs. Compare with `storedRowMatches` from `src/lib/stored-row.ts` before an upsert of derived or repeated data; `updatedAt` of an unchanged row must stay, because other fingerprints read it. A repeated Health packet stores `{ sameAsSnapshotId }` in `HealthSyncSnapshot.rawPayload`.
- Do not add inline publication to a write path. Health, Day, and stepper writes now mark model currentness stale and leave publication to the worker (`29d69a6b`). The owner has not yet approved this model (plan item W-4), so do not change it without a decision.
- Workers own claim, lease, retry, ack, and ordering. An extracted step is a pure function or a service call that receives the lease context. It must not hide queue state.

Migrations and release tooling:

- Applied migrations under `prisma/migrations/` are immutable. A change is a new additive migration with a later timestamp. Do not edit or delete an applied migration file.
- A new release script or workflow replaces an equivalent one, or the PR states why nothing can be removed. Baseline on 2026-12-10 (origin/main `55fe186c`, counted with the plan's filter): 11 workflows (~6,600 lines) and 117 release-related scripts (~36,600 lines). Do not let these grow without a removal. The boundary test caps GitHub workflows at 11; the script count and migration immutability are reviewed by hand.

Enforcement:

- `tests/module-boundary-architecture.test.ts` enforces the dependency, route, cycle, and size rules above. It records existing debt as exact lists. Fixing a recorded item means deleting its entry in the same change. Raising a size or workflow baseline needs a reviewed reason.
- Other boundary tests: `tests/training-route-architecture.test.ts` and `tests/client-ui-architecture.test.ts`. When you introduce a new boundary, add a matching `tests/*-architecture.test.ts` only if the owner asks (see Working mode); existing boundary tests keep running in CI.

## Authentication and route protection (deny by default)

Every page and API route requires a signed-in user unless it is on the public list. Nothing is public by omission.

- **Public:** `/login`, `/register`, `/forgot-password`, `/` (redirects), `/qa/body-map-iphone` (404 unless `BODYCAST_B2_IPHONE_QA_ENABLED=1`), and the auth, registration, health, readiness, and dev body-map prototype API routes listed in `tests/route-protection.test.ts`. The proxy also lets through exercise illustrations, the public body-map manifest, and versioned GLB files.
- **`src/proxy.ts`** redirects any request without a session cookie to `/login`. Its matcher covers every page (it excludes only `/api`, `/_next`, and the icons). This is an optimistic check on cookie presence, not a validation. A forged cookie passes it.
- **The real check** is per page and per route. Pages sit under a layout that calls `requireSignedInPage()` from `src/modules/auth/page-guard.ts`; it redirects to `/login`, or to `/password-setup` when a password change is required. Every API route authenticates itself (`getSessionPrincipal`, `getProfilePrincipal`, `getAuthenticatedUser`, or an agent key) and answers 401 before it validates input, so an unauthenticated caller learns nothing from a 400.
- **New page:** place it under a folder whose layout calls `requireSignedInPage()`. **New API route:** authenticate first. `tests/route-protection.test.ts` walks every `page.tsx` and `route.ts` and fails on one that is neither guarded nor allowlisted. Adding a path to its public lists needs an owner decision.
- **Local demo mode** (`BODYCAST_DEMO_MODE=1` with `NODE_ENV` development or test, `isLocalDemoMode()`) skips the page guard and serves demo data. It cannot be enabled in production. Do not use it to prove an auth behavior.

## Calorie diary and food catalog

- **Where things live.** `src/modules/calorie-diary/` (entries, units, meal slots, nutrition goals, agent keys, calorie-source preference), `src/modules/food-catalog/` (search, normalization, spelling correction, barcode rules, PostgreSQL adapter), and `src/modules/nutrition-source/` (phone-versus-diary arbitration). UI is `src/app/calorie-diary/`. API is `/api/v1/calorie-diary/**`, `/api/v1/food-catalog/**`, `/api/v1/calorie-agent-keys`, `/api/v1/agent/calorie-diary`, and `/api/v1/profile/{calorie-source,nutrition-goals}`. The product plan is `docs/plans/calorie-diary-implementation-plan.md`; data sources and the search benchmark are in `docs/research/food-catalog-data-sources.md`.
- **Entries are immutable snapshots.** `CalorieDiaryEntry` stores name, brand, barcode, and nutrients as they were when logged; editing a catalog product never rewrites past entries. The `*Per100` columns hold values per `unitBasis(unit)`: 100 for `g` and `ml`, 1 for a piece (`pc`) or a serving (`sv`), whatever the column name says; `basisAmount` records it. An unknown nutrient (`null`) stays unknown, and a day total with any unknown item is unknown, never zero. A quick entry (one-off, no catalog product) is stored with amount 100 g so totals equal the entered values; an entry written through the agent endpoint has source `ai-quick`.
- **Intake note.** The Model status page (`/diagnostics`, not the diary) lists the finished days of the last 28 without any food from the diary or the phone and offers "less / as usual / more / much more" (`IntakeMark`, `GET`/`PUT /api/v1/calorie-diary/intake-mark`, shares −30 / 0 / +35 / +80 % of the person's usual day, `intake-mark-v1`). The model reads it through `nutrition-source/intake-mark-reader-v1.ts`, ignores it once food exists, and the trainer does not see it. Notes are changed, never deleted.
- **Writes are idempotent.** A create needs an `Idempotency-Key` UUID header (428 without it). The evidence is `CalorieDiaryOperation`, scoped by profile: the same key with a different payload answers 409. Dates are `YYYY-MM-DD` strings in the diary calendar timezone; meal slots are `breakfast`, `lunch`, `dinner`, `snack`; units are `g`, `ml`, `pc`, `sv`.
- **Source priority.** `Profile.calorieSourcePriority` is `phone` or `diary`. `selectNutritionSourceV1` (`nutrition-source-selection-v1`) picks one complete source per day: the profile priority when both have positive calories, otherwise the one that has calories, and legacy phone values when neither does. Raw phone observations and diary snapshots are never rewritten. History, dashboard, and model readers go through `src/modules/nutrition-source/`; do not add a parallel selection rule.
- **Aggregation scales by `basisAmount`.** `aggregateDiaryNutritionV1` computes `per × amount / basisAmount`, so a piece or a serving counts as its count times the per-unit value, exactly as the diary page totals it. Every reader that loads diary rows (`source-loader.ts`, `physiology-v7-runtime.repository.ts`, `nutrition-source-reader-v1.ts`) selects `DIARY_NUTRITION_ROW_SELECT` from `source-selection-v1.ts`; do not list the columns by hand, because a read without `basisAmount` counts a piece 100 times too low. An unusable basis makes the nutrient unknown, not zero. The fix (2026-12-14) kept the `nutrition-source-selection-v1` revision: the selection rule and the output shape are unchanged, and grams, millilitres, and quick entries give identical values. Days already published with a mis-scaled piece or serving entry stay as published until the model recalculates them; a historical replay is a production operation that needs its own order.
- **Food search** (`food-catalog-search.ts`) runs in stages and stops at the first that fills the page: exact barcode, then name prefix, then name and brand similarity, then tag search. Spelling correction runs only when the typed words find nothing. Barcodes keep leading zeroes; only a checksum-valid GTIN-12 or GTIN-13 gets a padding alias, and UPC-E expands to UPC-A. One barcode maps to one product, and duplicates point to the kept row through `duplicate_of`.
- **Search indexes.** Trigram search on `search_text` and `search_tags` uses GIN `gin_trgm_ops` indexes. GiST was replaced because the ranking orders by match tier first, so a KNN `<->` order is never used (median 1100 ms on GiST against 82 ms on GIN over 3.2 million rows). The word vocabulary used for corrections keeps a GiST index. A migration that creates a catalog index holds exactly one statement per file.
- **Catalog data** comes from USDA FoodData Central, Open Food Facts (ODbL, attribution), and UK CoFID through `scripts/nutrition/`. Raw downloads and normalized files stay outside Git, and no raw food database is committed. A one-time catalog copy to a server uses `scripts/nutrition/ship-food-catalog.sh` after the schema migrations; it replaces the catalog tables as a whole.
- **Calorie agent endpoint** `/api/v1/agent/calorie-diary` accepts only `Authorization: Bearer bc_agent_<lookup>.<secret>`, never a cookie. The key (`CalorieAgentKey`) is stored as a SHA-256 hash, shown once, scoped to one profile, limited to 60 requests per minute per key, and managed through `/api/v1/calorie-agent-keys`. `GET ?from&to` is read-only, inclusive, at most 366 days, and reports a day without entries as no data. `POST` adds a quick entry and requires `Idempotency-Key`. CORS is open because no cookie is involved.
- **MCP connector** `/mcp/{agentKey}` (stateless MCP over Streamable HTTP, `src/app/mcp/[agentKey]/route.ts`, handler `mcp-calorie.http.ts`, tools `mcp-calorie-server.ts`) gives AI apps that cannot run code (Claude on the free plan, as a custom connector) the same diary: `get_norms`, `read_diary`, `get_entry`, `add_entry`, `update_entry`, `delete_entry` (needs `confirm: true`). It calls the same operations as the Agent REST routes through `agent-operations.ts` and shares the per-key limit through `agent-access.ts`; do not copy nutrition or validation rules into it. The key is part of the URL, so it is the authentication and a secret: no code on this path may log the request URL or path (a test pins it), `/mcp/` is excluded from the proxy's login redirect, and the reverse proxy must redact `/mcp/*` in its error log (`docs/development/production-deploy.md`). Revoking the key stops the connector at once. `add_entry` refuses an identical entry from the same owner within 2 minutes (`409 duplicate_entry`) unless `force`; the REST create does not. Docs: `docs/api/calorie-diary-agent.md`.
- **Fibre (optional, off by default).** `Profile.fibreTracking` (Profile → Nutrition, `/api/v1/profile/fibre`) switches fibre on; off hides it everywhere and deletes nothing. Stored as `fibreGPer100` on `CalorieDiaryEntry` (same `basisAmount` scheme as the other nutrients) and `fibre_g` on `food_catalog_products`. A stated `0` is `0`; only a missing value is `NULL`, and a day total with any unknown entry is partial (`≥`), never a zero. `fibreUntracked` marks an entry or product added without fibre accounting (every entry before the feature, every user-made product made with the switch off), so a fibre-tracking user sees "без обліку" rather than "no data". A catalog entry takes fibre from the catalog row; a manual product or quick entry keeps the typed fibre only while the switch is on. The norm is computed, never typed: `fibre-reference.ts` (`fibre-intake-reference-v1`, IOM adequate intake by age and sex; `null` without date of birth, under 1 year, or sex from age 9). The agent endpoint requires `fibreG`: a call without it (or with `null`) is not an error but a 200 `{written:false, status:"fibre_required", instruction, example}` and nothing is stored (`agent-fibre-instruction.ts`); success is `{written:true, entry}` with 201. The agent API is a full CRUD under the same bearer key and the same 60 requests per minute per key (`agent-http.ts` holds CORS, the limit and `authorizeAgent`; each route file still resolves the key itself): `POST` adds a quick entry, `GET ?from&to` reads a period, `GET|PATCH|DELETE /entries/{id}` reads, changes or deletes any entry of the key's profile (PATCH takes whole-entry values for name, date, mealSlot, calories, protein, fat, carbs, fibre, and amount for a plain grams or millilitres entry; the server stores them as the entry's own per-basis snapshot and never touches a catalog product; a quick or portion entry's amount answers 422; another profile's entry answers 404; a repeated delete answers 404), and `GET /norms` returns the owner's calorie, protein, fat and carb goals as set (null when unset, never invented) and the computed fibre norm. The agent always sees and records fibre, whatever `fibreTracking` says: an agent write or edit of fibre is accounted for (`fibreUntracked=false`), and `/norms` states the fibre norm with `shownToOwner` for the switch. Fibre is shown in the diary, profile and API only; the dashboard and history read through `nutrition-source/`, whose output shape is unchanged (`DIARY_NUTRITION_ROW_SELECT` deliberately has no fibre). On a server, fill catalog fibre with `scripts/nutrition/backfill-food-fibre.ts` (dry run by default, `--apply`, or `--emit file.csv` for a psql load; touches only non-user rows and never overwrites with unknown). Never use `ship-food-catalog.sh` for this: it truncates `food_catalog_products CASCADE` and would destroy user products and corrections.
- **Barcode scanner** (`src/app/calorie-diary/scanner.tsx`, `@zxing/browser`) asks for the back camera at 1920×1080 and for 2× zoom up front, uses hardware zoom where the browser exposes it and digital zoom otherwise, and shows a square canvas only after the picture is stable, so nothing jumps. Form fields stay at 16 px or more on coarse pointers; smaller makes iOS Safari zoom the page on focus. Desktop emulation does not prove camera behavior; verify on a real phone.

## Trainer access

- A trainer reads another person's training and nutrition, read-only. `src/modules/trainer/` owns it; the plan is `docs/plans/trainer-access-plan.md`. Pages are `/trainer` and `/trainer/[linkId]`; the profile tab "Тренер" holds the trainer mode, the code and the consent.
- `TrainerService.trainee()` and `trainees()` are the only way from a trainer to a trainee's profile id, and they run on every request. A connection that is missing, ended, someone else's, or whose trainer switched the mode off answers 404. Never take a profile id from the request, and never let the trainer open the trainee's own routes.
- A `TrainerLink` row exists only while the connection is active; either side deletes it. One trainee has one trainer. A code works once for 7 days and is stored as a SHA-256 hash.
- The trainer sees what `TRAINER_CONSENT_TEXT` lists and nothing else: no body weight, sleep, heart rate, forecast, model state, or calendar notes. Showing more needs a new consent version that the trainee accepts.
- Reads go through `training-share.*` and `loadNutritionForPeriod`; keep their column lists narrow. A module the trainee switched off is not read.

## Personal data

- `src/modules/account/account-tables.ts` lists the tables a deleted account is removed from, in order, and the tables of the download. `tests/account-data.test.ts` fails when a new table with a person's data is in neither list.
- `privacy-notice.ts` must stay true: a new recipient of data, another hosting company or a longer life of backups changes its text in the same commit. A changed consent text is a new version in `registration-consent.ts`.
- The profile-one account (`AUTH_PROFILE_ONE_OWNER_EMAIL`) cannot be deleted from the page.

## Errors and letters to the owner

- A route that answers 500 returns `internalErrorResponse(error, "METHOD route")` from `src/lib/http/internal-error.ts`; a route with its own error code calls `reportInternalError` first. Log the static route name, never the requested address. The MCP connector uses `reportInternalErrorQuietly`, which writes nothing to the log.
- `src/modules/operations/` counts `error` log events in `OperationsSignal`. The site container sends the letters, because the worker container has no way out to the internet. Use the `error` level only for something the owner should fix.
- Backups: `docs/operations/backups.md`.

## Design system (authoritative)

- Canonical skill: `.agents/skills/bodycast-design-system/SKILL.md`.
- Visual tokens: `src/app/globals.css` (always-dark Training theme in the current rollout).
- The BodyCast Design System Skill is authoritative for product UI, provenance, Body Map, and data presentation.
- Generic design skills (`frontend-design`, `web-design-guidelines`, `vercel-react-best-practices`) may supplement hierarchy, accessibility, and performance. They never override the BodyCast Design System.
- Reuse shared components (`AppNav`, `HelpTip`, existing inputs/buttons/dialogs) before inventing primitives.
- Do not introduce generic AI dashboard aesthetics that conflict with BodyCast.

## Confirmation before destruction

- Anything the UI deletes, removes, archives, revokes, rejects or clears asks first with a confirmation the person answers (`window.confirm`, naming what goes). No single tap removes data, including a row in an editor draft. `tests/destructive-confirmation-architecture.test.ts` fails when a UI file sends a `DELETE` without `confirm(` or a listed handler loses its prompt; a new destructive action joins its list.

## UI/UX workflow

1. Inspect the target route, neighboring screens, spacing/hierarchy, and desktop/mobile behavior before editing.
2. State CURRENT / APPROVED / PROPOSED / UNKNOWN when changing design contracts.
3. Implement only the requested scope; no unsolicited global redesign.
4. For visual work, take one look in a real browser at 390 and 1280 px and put one screenshot in the report (see Working mode). TypeScript/unit tests alone are not UI acceptance.
5. Check only what the change touches, such as labels, the states it affects, and focus on its controls.

For BodyMap iPhone QA, use the test-only `/qa/body-map-iphone` route guarded by the exact `BODYCAST_B2_IPHONE_QA_ENABLED=1` flag. Keep the 3D asset unrequested until the explicit Start action; compare only the paired first/repeat requests for the same digest-versioned URL and per-run key. Capture responsive screenshots in fresh viewport contexts; Playwright WebKit dynamic-resize screenshot stability is unavailable while its context and R3F frames remain healthy. Mark missing browser cache/memory metrics unavailable, and never infer CDN hit/miss or physical iPhone behavior from Chromium/WebKit mobile emulation. Preserve the proxy allowlist and profile-scoped analytics API auth.

## Physiological and scientific contracts

- Unavailable / unknown energy is not confirmed zero. Preserve provenance and uncertainty.
- A gap of up to seven days never stops the model (owner decision, 2026-12-25). Food is filled by `nutrition-gap-bridge.ts` and walking by `activity-gap-bridge.ts`, from the nearest recorded days. A filled day stays marked as an estimate and is never a donor for the forecast or recovery. From model version 8 (`bodycast-physiology-v8`, owner request 2026-12-31) an unknown stretch of up to 30 days after at least 14 complete days is also filled (`scale-fit-gap-bridge.ts`): food starts from the last 28 observed days and is shifted to fit the weigh-ins after the stretch; such days never enter calibration and are never donors. Anything longer, or without that history, stays unknown and goes through recovery. Version 8 also starts brisk walking (MET 3.8) at 4.5 km/h; older versions keep their rules.
- Unified V4 is the version for every profile. The refresh worker moves a profile that is still on V3 during its recalculation (`unified-v4-publication.ts`); no request, deploy, or startup does it.
- InBody is a dated, device-specific reference. For InBody 580, unknown measurement uncertainty is not zero; do not infer it from display precision/correlation or copy calibration coefficients from another device model. Preserve report provenance and as-of semantics; never overwrite daily health observations or previously stored model snapshots.
- Do not invent physiological mathematics or rewrite raw source observations.
- InBody references are immutable, profile-owned dated reports under `src/modules/body-composition/`, separate from daily health observations. The strict input and report-field contract is `reference-measurement.schema.ts` plus `src/model/body-composition/inbody-report-data.ts`; persistence is `reference-measurement.repository.ts`, and the profile UI is `profile-body-composition-reference.tsx`. Keep device/date/source provenance, direct report values, and arithmetic derivatives distinct. The forecast consumes report weight and direct fat mass when provided (otherwise derives fat mass from report body-fat percentage), and reported ECW replaces the pre-existing ECF estimate at/after `measuredOn`; it closes residual lean mass against the existing as-of glycogen, then continues the existing dynamic-RMR and simulator equations. Forecast-only TBW/ICW outputs use reported compartments as a dated anchor; future ICW changes only through the existing glycogen-associated-water transition, ECW through the existing ECF transition, and TBW/ECW-to-TBW are projected from those compartments. FFM, SMM, segmental values, BMR, BMI/SMI, score, and impedance remain dated report values without a compatible independent model state; do not infer new compartments or equate BMR to RMR. This path never rewrites daily observations, saved DailyModelState, V7 snapshots, or prior outputs. Do not apply a universal device correction, treat reference ranges as measurement error, infer uncertainty for derived compartments, or change parameters the report does not measure.
- Preserve Garmin mechanical priority, manual MS100 priority, reconciliation, distance conservation, occupational deduplication, strength-estimate freshness, partial coverage, Unified uncertainty, and forecast donor filtering unless the task explicitly changes them.
- Default active model remains isolated from staged selection versions. Do not activate staged selection-v1 by default.
- Keep staged versus active visibility and exact activation rollback semantics intact.

## Data and Prisma safety

- Prefer isolated `*_test` databases on localhost for agent work.
- Never point MCP, scripts, or ad-hoc tools at production PostgreSQL.
- Do not send production credentials, personal health records, or `.env` secrets to external MCP/design services.

## Git and worktrees

- Default for this repo: commit and push straight to `main` with no PR or feature branch (the owner's direct-push rule). Fetch and rebase onto `origin/main` before pushing. Do not modify other agents' occupied worktrees or unfinished feature branches unless explicitly assigned.
- No force-push to main/master. No destructive git rewrites unless the user explicitly orders them.
- Unfinished BodyParts3D work is out of scope unless the user explicitly assigns that branch/worktree.

## Testing

- Prefer targeted unit/integration tests for the changed surface, then broader suites when risk warrants it.
- Authenticated browser-to-Next.js-to-PostgreSQL lifecycle checks live in focused `tests/integration/*-browser.integration.test.ts` files. Keep them on synthetic data with the loopback `*_test` database guard and deterministic cleanup; the retrospective Training browser check runs once in CI's Auth PostgreSQL job after Chromium installation and is excluded from generic integration shards.
- Prisma validate / migrate only against isolated test databases unless production operations are separately authorized.
- Browser check for visual changes follows the Working mode section above (one look at 390 and 1280 px).
- CI requires 85% lines and functions, 82% statements and 75% branches over all unit tests together (`vitest.config.ts`; the way Vitest 5 counts them). There is no floor per file. A new guarded `layout.tsx` is covered by `tests/protected-layouts.test.ts`.
- After a transient CI failure (for example an apt or Chromium install error), rerun the whole workflow run (`gh run rerun <run-id>`), not `--failed`. A partial rerun leaves the latest attempt without the image artifact, and the production deploy gate then fails.
- On Windows, a `node_modules` junction inside a worktree must be removed with `cmd /c rmdir` before `git worktree remove`, so Git cannot follow it into the real `node_modules`. Do not put a junction inside a folder that is bind-mounted into Docker: Next reports "Symlink node_modules is invalid, it points out of the filesystem root". Let the container create an empty `node_modules` instead.
- Keep local login credentials and demo data out of Git. `.local-data/` is not in `.gitignore`; check `git status` before every `git add` and never stage it.

## Production operations (separate authorization required)

- Before release-related work, read `docs/development/production-deploy.md` and its linked migration
  runbook. For rehearsal work, also read the
  [isolated deployment rehearsal section](docs/development/production-deploy.md#isolated-deployment-rehearsal).
  Treat them as the release source of truth; verify dated evidence against the exact source and live
  release state. Do not start by rediscovering operational procedures or execute a path the runbook
  marks unavailable or unsupported.

### Zero-downtime priority (governs every release and migration)

- The primary goal is that the public site keeps serving during every production migration and deploy. Plan every change so the currently running app and the new app both work against the schema at each step.
- Maintenance or non-serving mode is a last resort. Use it only after showing, in the release plan, that zero-downtime is impossible or unsafe for the specific change. Keep the window as short as possible and state the reason in the release evidence.
- Make schema changes expand-only first: new tables, nullable or defaulted columns, new indexes, and new constraints added as `NOT VALID` followed by a separate `VALIDATE`. The old app must keep working. Drops, renames, type changes, and `NOT NULL` on existing data belong in a later contract release, after the old app is gone.
- Ship the schema in one release and the app that reads it in the next, or deploy the app via `blue-green-serving` once the schema is compatible with both versions.
- Keep DDL lock-friendly: set a short `lock_timeout`, avoid long `ACCESS EXCLUSIVE` locks on large hot tables, and run backfills in batches outside the DDL transaction.
- Do not switch a run to maintenance to make a preflight, backfill, or deploy easier or faster. If a run has already entered maintenance and then fails, restore public serving first (route back to the healthy app, app and worker reattached to their networks, worker restart policy back to the compose value), verify public readiness, and only then report.
- The current gate allows the online path only for the exact InBody `reportData` set. Extending online execution to other additive migrations changes the release gates and needs an explicit user order; propose it, do not implement it on your own.

The following require an explicit user order beyond ordinary code changes:

- production Prisma migrations;
- historical replay;
- selection activation / visibility promotion;
- production deployment.

Merge of source code to `main` is not authorization for those operations. Production deploy is manual (`workflow_dispatch` + confirmation) and must not run on pull requests.

For every ordinary production app release, verify fetched `origin/main`, the full
candidate SHA, and successful required CI for that exact SHA before dispatch.
Use the standard `confirm_production_deploy=deploy` path with
`non_serving_deploy=false` and all special-mode inputs false; authorization must
resolve this to `blue-green-serving` before the production environment or SSH
credentials are entered. Never run an ordinary deploy with
`non_serving_deploy=true` or describe a maintenance-only staging run as
blue-green. Keep the prior healthy app serving until the exact candidate passes
container health and application readiness, then use the atomic Caddy route
cutover and verify the loaded route plus public HTTPS/API postflight. If there is
no healthy prior app, do not claim continuous Blue-Green availability; preserve
maintenance and use only the separately authorized schema/recovery serving mode
that proves the exact schema marker and candidate readiness before route cutover.
Explain that maintenance window explicitly in release evidence.

For the InBody `reportData` schema expansion only, the migration runbook permits
the explicitly owner-authorized `online-inbody-expansion` path when its exact
pending set and healthy serving topology pass all signed preflight checks. It
must keep the old app and public route serving, use the short DDL lock timeout,
and abort on changed topology or lock contention. Afterward, select the serving
path matching the resulting marker: use ordinary exact-SHA `blue-green-serving`
when its marker contract admits that path, or the distinct online-InBody serving
handoff below for the exact Training V2 `schema-applied` marker. Never substitute
maintenance/non-serving mode for this online expansion or call the schema step
itself a Blue-Green deployment. The exact pending migration fails its initial
read-only preflight if maintenance mode is selected; that snapshot does not
reattach app networking or change the route.

If the completed online InBody run leaves the exact `training-session-context-v1`
V2 `schema-applied` marker, its serving handoff may use only the separately
owner-confirmed `serve_online_inbody_expansion=true` path, resolved as
`online-inbody-serving` before production credentials are read. It must pass the
normal exact-main CI, signed migration marker, DB identity, read-only schema,
candidate health/readiness and atomic Caddy cutover gates while the prior app
keeps serving. The deploy handoff pins any permitted runtime image refresh by
exact origin/deploy blobs and fingerprints the rest of `src` and `public`; never
broaden that exception or switch to maintenance/non-serving mode.

## Tooling notes

See `docs/development/agent-tooling.md` for optional user-level tools (Context7, Playwright MCP, Figma MCP, IDE extensions) versus required project files.

## Release script simplicity

Keep deployment and migration scripts as small as the working release requires. Reuse existing checks and remove redundant checks when they prevent a supported release. Verify the actual runtime behavior before adding a gate. Keep database identity, backup and restore, migration integrity, and safe traffic cutover checks. For legacy containers without Docker healthchecks, use a real readiness probe where the release tooling supports it. Avoid adding workflows or parallel release mechanisms for one-time issues.
