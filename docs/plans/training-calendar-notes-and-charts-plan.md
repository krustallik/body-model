# Training Calendar Notes, Work Visibility & Chart Improvements

## Scope

1. **InBody-calibrated body fat trend continuity (`src/modules/body-composition/inbody-calibrated-trend.ts`)**
   - Reconcile consecutive InBody anchors (`[anchor_i, anchor_{i+1}]`) by smoothly distributing the cumulative model drift across the segment so the calibrated line hits both `anchor_i` and `anchor_{i+1}` exactly while preserving day-to-day physiological shape from the model.
   - Keep connected InBody segments in a single continuous chart series (`modelBodyFat<runIndex>`), breaking only across genuine unmodeled gaps where an anchor has no nearby model observation.
   - Always include each InBody anchor date itself in the calibrated series when bridged so a newly recorded InBody never floats detached from the preceding modeled days.

2. **History Work chart upgrade (`src/app/history/history-charts.tsx`)**
   - Replace the connected line chart for occupational work hours with a vertical bar chart (`BarChart` with `0` baseline over every calendar day in the selected period), value labels, period summary (worked days, total hours, average per shift), tooltip, and click-to-edit support.

3. **Training Calendar: Day Comments & Work Indicators**
   - **Additive schema change:** add `TrainingCalendarNote` (`id`, `profileId`, `date` `VARCHAR(10)`, `note` `VARCHAR(500)`, `createdAt`, `updatedAt`, `@@unique([profileId, date])`, FK to `Profile` `onDelete: Cascade`).
   - **New module & API (layered, service-delegated, authenticated):**
     - `src/modules/training/training-calendar-note.schema.ts`
     - `src/modules/training/training-calendar-note.repository.ts`
     - `src/modules/training/training-calendar-note.service.ts`
     - `src/app/api/v1/training/calendar-notes/route.ts` (`GET`, `PUT`, `DELETE` — authenticated via `getSessionPrincipal`, origin-checked on mutations, delegates to service).
   - **UI updates (`src/app/training/training-calendar-panel.tsx`, `src/app/training/training-calendar-day-modal.tsx`, `src/app/training/training.module.css`):**
     - Show work badges/pills (`Робота · X год`) on calendar cells and in the day modal (respecting `workTracking` preference), with quick edit via `WorkActivityDialog`.
     - Show day-comment badges/snippets on calendar cells and an inline comment editor (save / edit / delete) inside the day modal so the user can record reasons like illness or rest days.

## Safety & Verification

- Back up the local PostgreSQL database with `pg_dump -Fc` and verify the archive with `pg_restore --list` before applying the additive migration.
- Applied migrations remain untouched; migration is strictly additive (`CREATE TABLE "TrainingCalendarNote"`).
- Verify unit tests, `tests/module-boundary-architecture.test.ts`, `tests/route-protection.test.ts`, `tests/training-route-architecture.test.ts`, `npx tsc --noEmit`, `eslint`, and local browser QA (390 px and 1280 px) with screenshots.
- Production DDL and production deploy are NOT executed without a separate explicit order.
