<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# BodyCast agent instructions

Shared project instructions for Cursor, Codex, and other coding agents. Keep this file portable: repository-relative paths only; no machine-specific absolute paths.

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
- LIVE session inactivity expiry reuses the existing production Training refresh worker poll/liveness lifecycle and the profile-locked `TrainingService`/`TrainingRepository` finalizer. For `finalizeAt` accounting, do not add a preliminary fast-path lock probe: it may release the profile lock before the snapshot/status transaction and invert the stale-writer race. Recheck latest set completion and commit snapshot, completion status, invalidation, and idempotency evidence under the same profile lock. Preserve the 30-minute start/completion timestamp semantics, saved-set snapshots, empty-session deletion, and operation idempotency; do not add a separate scheduler, timer field, or hidden completed empty workout. Training entry/edit/copy UI must not expose `restBeforeSeconds`; preserve legacy values by omitting the property from unrelated writes. Any pace statistic is based on valid LIVE `completedAt` observations and may include rest/logging delay, not actual set duration.
- Program planned-set inputs are transient editable strings so a user can clear and replace a number; validate an integer from 1–50 on add/save and never coerce a blank draft to zero. `plannedSets: 0` remains the existing free-workout no-target contract, not an editable planned-set count.
- Diagnostics recalculation must reuse that persisted queue/status contract: distinguish manual recalculation generation from source-only work, preserve publication-currentness checks, and do not display stale diagnostics as current while refresh is pending or ambiguous. Keep request timeouts finite and reconcile an ambiguous submission through persisted status.
- Treat versioned source modules as the authority for formulas, source priority, provenance, uncertainty, taxonomy, mappings, and persisted snapshot meaning. In particular, keep BodyMap presentation separate from `body-map-catalog-v2.ts`, `exercise-anatomy-mapping-v3.ts`, and `body-map-training-analytics-v1.ts`; keep Training load presentation separate from `load-accounting-v1.ts` and `persisted-load-accounting-v1.ts`.
- Add pure behavior tests with the owning module’s focused test suite. Put transaction, locking, migration, and race tests in isolated PostgreSQL integration suites; preserve existing comparator and contract tests rather than weakening frozen assertions.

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

Versioned contracts and frozen evidence:

- A formula, source priority, provenance rule, uncertainty model, taxonomy, mapping, or persisted snapshot meaning changes by adding a new version. Do not edit a shipped version in place, merge versions with similar names, or remove the reader for an old one.
- Do not re-pin frozen comparator fixtures under `tests/fixtures/refactor-comparator/` to make a test pass. A pin change needs an explicit owner decision.

Writes, publication, and workers:

- Do not add inline publication to a write path. Health, Day, and stepper writes now mark model currentness stale and leave publication to the worker (`29d69a6b`). The owner has not yet approved this model (plan item W-4), so do not change it without a decision.
- Workers own claim, lease, retry, ack, and ordering. An extracted step is a pure function or a service call that receives the lease context. It must not hide queue state.

Migrations and release tooling:

- Applied migrations under `prisma/migrations/` are immutable. A change is a new additive migration with a later timestamp. Do not edit or delete an applied migration file.
- A new release script or workflow replaces an equivalent one, or the PR states why nothing can be removed. Baseline on 2026-12-10 (origin/main `55fe186c`, counted with the plan's filter): 11 workflows (~6,600 lines) and 117 release-related scripts (~36,600 lines). Do not let these grow without a removal. The boundary test caps GitHub workflows at 11; the script count and migration immutability are reviewed by hand.

Enforcement:

- `tests/module-boundary-architecture.test.ts` enforces the dependency, route, cycle, and size rules above. It records existing debt as exact lists. Fixing a recorded item means deleting its entry in the same change. Raising a size or workflow baseline needs a reviewed reason.
- Other boundary tests: `tests/training-route-architecture.test.ts` and `tests/client-ui-architecture.test.ts`. When you introduce a new boundary, add a matching `tests/*-architecture.test.ts`.

## Design system (authoritative)

- Canonical skill: `.agents/skills/bodycast-design-system/SKILL.md`.
- Visual tokens: `src/app/globals.css` (always-dark Training theme in the current rollout).
- The BodyCast Design System Skill is authoritative for product UI, provenance, Body Map, and data presentation.
- Generic design skills (`frontend-design`, `web-design-guidelines`, `vercel-react-best-practices`) may supplement hierarchy, accessibility, and performance. They never override the BodyCast Design System.
- Reuse shared components (`AppNav`, `HelpTip`, existing inputs/buttons/dialogs) before inventing primitives.
- Do not introduce generic AI dashboard aesthetics that conflict with BodyCast.

## UI/UX workflow

1. Inspect the target route, neighboring screens, spacing/hierarchy, and desktop/mobile behavior before editing.
2. State CURRENT / APPROVED / PROPOSED / UNKNOWN when changing design contracts.
3. Implement only the requested scope; no unsolicited global redesign.
4. For visual work, verify in a real browser at 360 / 390 / 768 / 1280 px. TypeScript/unit tests alone are not UI acceptance.
5. Check labels, contrast, focus, touch targets, reduced motion, loading/error/empty states, and localization.

For BodyMap iPhone QA, use the test-only `/qa/body-map-iphone` route guarded by the exact `BODYCAST_B2_IPHONE_QA_ENABLED=1` flag. Keep the 3D asset unrequested until the explicit Start action; compare only the paired first/repeat requests for the same digest-versioned URL and per-run key. Capture responsive screenshots in fresh viewport contexts; Playwright WebKit dynamic-resize screenshot stability is unavailable while its context and R3F frames remain healthy. Mark missing browser cache/memory metrics unavailable, and never infer CDN hit/miss or physical iPhone behavior from Chromium/WebKit mobile emulation. Preserve the proxy allowlist and profile-scoped analytics API auth.

## Physiological and scientific contracts

- Unavailable / unknown energy is not confirmed zero. Preserve provenance and uncertainty.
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

- Respect Git worktree isolation. Do not modify `main`, other agents' occupied worktrees, or unfinished feature branches unless explicitly assigned.
- No force-push to main/master. No destructive git rewrites unless the user explicitly orders them.
- Unfinished BodyParts3D work is out of scope unless the user explicitly assigns that branch/worktree.

## Testing

- Prefer targeted unit/integration tests for the changed surface, then broader suites when risk warrants it.
- Authenticated browser-to-Next.js-to-PostgreSQL lifecycle checks live in focused `tests/integration/*-browser.integration.test.ts` files. Keep them on synthetic data with the loopback `*_test` database guard and deterministic cleanup; the retrospective Training browser check runs once in CI's Auth PostgreSQL job after Chromium installation and is excluded from generic integration shards.
- Prisma validate / migrate only against isolated test databases unless production operations are separately authorized.
- Browser interaction QA is required for UI acceptance when the task is visual.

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
