# BodyCast

BodyCast is a personal health, nutrition, and training application. It puts daily measurements, a calorie diary, workouts, and a body-composition model that adapts to one person into a single timeline, and uses them to forecast weight and plan a goal.

The project emphasizes source provenance and data quality: missing measurements remain unknown, workout energy shows where an estimate came from, and model outputs expose freshness and coverage instead of presenting one unexplained score.

> BodyCast provides estimates and planning scenarios, not medical advice or guaranteed outcomes.

## Screenshots

All screenshots use the English UI and synthetic data created in an isolated local PostgreSQL database. They do not show a user's records. Desktop captures use a 1600px-wide viewport; phone captures use a 390px-wide mobile viewport.

### Desktop

| Daily overview | Health history |
| --- | --- |
| ![Dashboard with body, nutrition, movement, and sleep cards for one day](docs/images/bodycast-dashboard.png) | ![Health history with heart rate over a day and sleep stages](docs/images/bodycast-history.png) |

| Weight forecast | Goal planner |
| --- | --- |
| ![Weight forecast for 90 days with a likely and a wider range](docs/images/bodycast-forecast.png) | ![Planned weight trajectory that reaches a target on a chosen date](docs/images/bodycast-goal.png) |

| 3D Body Map | Trainer view |
| --- | --- |
| ![3D anatomy with trained muscles highlighted next to tonnage per session](docs/images/bodycast-body-map.png) | ![A trainer reading a trainee's workout calendar and sets](docs/images/bodycast-trainer.png) |

### Phone

| Calorie diary | Training calendar |
| --- | --- |
| ![Calorie diary with day totals, goals, fibre, and meals](docs/images/bodycast-calorie-diary.png) | ![Workout calendar with strength, stepper, work, and notes](docs/images/bodycast-training.png) |

| Active strength session | Model status |
| --- | --- |
| ![Active strength exercise with its illustration and set form](docs/images/bodycast-strength-session.png) | ![Model status with the days it covers and whether a forecast is available](docs/images/bodycast-diagnostics.png) |

## What it does

### Health and nutrition

- **Dashboard and history:** weight, body fat, nutrition, heart rate, sleep stages, steps, and workouts by day, with charts and an editor for a single day.
- **Health sync:** accepts Apple Shortcut packets through a validated API. A packet that repeats stored data changes nothing.
- **Calorie diary:** meals, portions, goals for calories and macros, optional fibre, a barcode scanner, and quick entries. Food search covers USDA, Open Food Facts, and UK CoFID data, corrects typos, and works in Ukrainian and English.
- **AI assistants:** a personal key lets an assistant read and write the diary through a REST API or an MCP connector, within rules it has to accept first.

### Training

- **Training diary:** programs, live and retrospective sessions, sets with weight, resistance bands, or bodyweight, reps in reserve, and notes on the calendar. A set entered without a connection is sent when it returns.
- **Matching with a watch:** links a diary session to the recorded workout and combines Stepper sessions without counting the same steps twice.
- **Body Map:** a 3D anatomy view that shows which muscles were trained, with tonnage and progress per muscle.
- **Trainer access:** a trainer sees the workouts and nutrition of people who agreed with a one-time code. It is read-only, and either side can end it.

### Model

- **Personal model:** estimates fat, lean mass, glycogen, and water from measurements and intake. A personal correction is accepted only when it predicts held-out days better than the general parameters.
- **Forecast:** weight and body composition for 7 to 365 days, from recent habits or an exact plan, with ranges that include measurement, start, and expenditure errors.
- **Goal planner:** finds the calories that reach a target weight by a date. When the target is out of reach within the chosen limits, it shows the nearest result instead of an invented one.
- **Model status:** shows which days the model covers, what is missing, and whether the saved result is current.

### Account

- Email-verified accounts, data separated by profile, and switches that hide modules a person does not use.
- Download of all personal data as one file, deletion of the account, and a privacy page.
- Letters to the owner about server errors, a silent worker, or an old backup. The server makes a daily encrypted backup and checks it.

## Technology

| Area | Technologies |
| --- | --- |
| Web application | Next.js 16 App Router, React 19, TypeScript 5, CSS Modules, Three.js |
| Data and persistence | PostgreSQL 17, Prisma 6 |
| Authentication | Better Auth 1.7 with email OTP and profile-scoped API keys |
| Validation and charts | Zod 4, Recharts 3 |
| Local infrastructure | Docker Compose |
| Quality checks | ESLint 9, TypeScript, Vitest 3, Playwright 1, GitHub Actions |

Pinned versions are defined by `package.json`, `package-lock.json`, `.nvmrc`, and the Dockerfiles.

## Architecture

The application uses the Next.js App Router for pages and HTTP endpoints. Route handlers validate requests, resolve a session or API-key principal, and delegate work to feature services and repositories. Prisma persists source records and versioned derived results in PostgreSQL.

Health and training changes invalidate affected calculations and enqueue durable refresh work. Model and energy publication uses source fingerprints, generations, and currentness fences so readers can distinguish current results from stale or unavailable outputs. The complete component diagram and data-layer notes are in [the architecture overview](docs/architecture/project-overview.md).

## Getting started

### Requirements

- Node.js 24 (the version pinned by `.nvmrc` and Docker)
- npm
- Docker Engine with Docker Compose v2 for the containerized development stack

Install dependencies and copy the safe example environment:

```bash
npm ci
cp .env.example .env
```

Set local-only values in `.env`. Never use a production `DATABASE_URL`, API key, Auth secret, or mail-provider credential for local development.

### Database setup caveat

The default local Compose startup runs the complete migration tree with bare `prisma migrate deploy`. That path still requires the legacy Profile 1 migration precondition, so `docker compose up --build` can stop at `20261027120000_auth_multiuser` on a brand-new empty database. The [PostgreSQL CI job](.github/workflows/ci.yml) has a separate pinned schema-baseline bootstrap that creates a zero-user schema and verifies ordinary registration. The [owner-gated production fresh-install path](docs/development/production-deploy.md#fresh-empty-postgresql-installation) is a separate operational workflow; it is not a local development bootstrap and remains pending isolated rehearsal and independent acceptance. Do not work around local setup by pointing commands at production.

The repository's seeded full-site preview is described in [the local QA guide](docs/qa/fullsite-preview.md). The seed refuses any database other than `bodycast_qa` at `127.0.0.1:55434` with the expected QA database role, then populates synthetic records and rebuilds model outputs through application services.

Once a local database has been prepared, the supported development container command is:

```bash
docker compose up --build
```

The development app is available at <http://localhost:3000>. Its Compose startup runs Prisma client generation and `prisma migrate deploy` against the local Compose database. Integration tests require a dedicated isolated PostgreSQL database; follow the CI workflow rather than reusing a production or personal database.

## Apple Shortcut sync API

Create a profile-scoped key while signed in under **Profile → Personal API keys**. The secret is shown only once. Send the complete key in the `X-API-Key` header; do not use a key ID or a `Bearer` prefix.

```bash
curl -X POST http://localhost:3000/api/v1/health/sync \
  -H "Content-Type: application/json" \
  -H "X-API-Key: YOUR_PERSONAL_API_KEY" \
  -d '{
    "days": [{
      "Date": "2026-08-22",
      "Weightkg": "89.15",
      "Steps": "23"
    }]
  }'
```

The sync API also accepts the newer range format with timestamped series such as `caloriesKcal`, `proteinG`, `fatG`, `carbsG`, `weightKg`, `bodyFatPercent`, and `averageWalkingSpeedKmh`. The server validates timestamps and series lengths, normalizes the payload, and retains individual observations for later analysis. See the health sync route schemas for the current request contract.

The range format can represent up to three calendar days. Calories and macros require one value per day; weight and body-fat use the last value recorded that day; walking speed is averaged. The server derives strength-training minutes from the latest workout's start and end times and leaves the value unknown when that workout started on another date. In legacy daily fields, `0` means no recorded value and is stored/read as `null`; repeated syncs update the daily record for that date.

## Testing and validation

Useful local commands:

```bash
npm run prisma:generate
npm run lint
npm run typecheck
npm run test:unit
npm run test:coverage
```

PostgreSQL integration tests require the isolated database identity and migration preconditions configured in [`.github/workflows/ci.yml`](.github/workflows/ci.yml). `npm run test:integration` must not be pointed at production. The full CI workflow also runs model smoke validations and a production build.

## Repository map

| Path | Responsibility |
| --- | --- |
| `src/app/` | App Router pages, route handlers, and page-level UI |
| `src/modules/health/` | Health sync, source normalization, retention, and workout feed handling |
| `src/modules/training/` | Strength diary, Stepper, workout matching, load accounting, and training refresh |
| `src/modules/model-episodes/` | Model episodes, persisted physiology state, and publication lifecycle |
| `src/modules/activity/` | Active Energy materialization, invalidation, and canonical publication |
| `src/modules/calorie-diary/`, `food-catalog/`, `nutrition-source/` | Diary entries and goals, food search and barcodes, choice between phone and diary calories |
| `src/modules/trainer/` | Trainer codes, consent, and the read-only view of a trainee |
| `src/modules/account/`, `auth/` | Data download, account deletion, privacy text, sign-in, and page protection |
| `src/modules/operations/` | Error signals and letters to the owner |
| `src/modules/model-forecast/`, `model-goal-planning/` | Forecast and goal scenario calculations |
| `prisma/` | PostgreSQL schema and migration history |
| `tests/` | Unit and PostgreSQL integration coverage |
| `scripts/qa/` | Guarded local-only preview setup |
| `scripts/ops/` | Daily encrypted database backup and its copy on another computer |
| `docs/` | Architecture, QA, research, and operational runbooks |

## Project status and operational notes

This repository contains a feature-rich personal application and active experimental model work. A route existing in the UI does not guarantee that every derived result is currently publishable; source coverage, model generation, and freshness gates remain visible parts of the product.

Production operations are separate from local development. Deployment and migration procedures are documented in [`docs/development/production-deploy.md`](docs/development/production-deploy.md), [`docs/development/production-migration-v5-runbook.md`](docs/development/production-migration-v5-runbook.md), and the related recovery runbooks. Ordinary application release and production schema change are distinct workflows; production migrations require their own authorization. Backups are described in [`docs/operations/backups.md`](docs/operations/backups.md).

No license file is present in this checkout. Add an appropriate license before inviting external contributions or granting redistribution rights.

## Possible next improvements

- Add and document a developer-facing one-command local bootstrap for a genuinely empty PostgreSQL database, without fabricating a legacy Profile 1. Keep it distinct from the test-only CI bootstrap and owner-gated production fresh-install workflow.
- Provide a local-only email capture method for OTP-based preview accounts without using production email credentials.
- Turn the manual steps behind the README screenshots into one command: sample diary and trainer data, a local session, and publication of the current model version.
