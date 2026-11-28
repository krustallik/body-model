# Production release operations

Production serving after the imported-data V4 recovery was accepted on
2026-11-27 at exact main SHA ec204ed5ce6ac3a7c90cacb698577aa3f5fd9061.
Treat this as dated evidence. Before a future operation, verify the current
deployed SHA, route, health, and database migration state. The V4 replay was a
one-time derived-data operation and is not part of an ordinary app release.

The deploy workflow exposes owner-only, exact-current-main dispatches for
non-serving deployment, first install, and (when specifically required)
serving after V4 recovery. Recovered serving never runs Prisma migrations and
keeps maintenance active until the PostgreSQL currentness fence commits the
route. Manual deployment verifies the GitHub triggering actor against owner ID
126446430.

Two other owner-confirmed serving dispatches remain available:

- `migration_free_serving=true` with `non_serving_deploy=false` and confirmation
  `serve-migration-free` replaces the existing app without running Prisma
  migrations. In the Blue-Green app-only path it verifies database identity,
  schema compatibility and candidate readiness before changing the route; it
  then checks the loaded route and public readiness/auth boundaries immediately
  after publication, restoring the prior route if those probes fail. It does not
  require Profile 1 raw-input fingerprints or Training/
  Unified currentness and does not run replay or recalculation. Auth/Training
  handoff modes also probe that anonymous Training history access remains
  unauthorized. The legacy non-Blue-Green serving path retains its raw-input
  and currentness checks. Any required data recovery is a separately authorized
  operation.
- `serve_schema_ready_release=true` with `non_serving_deploy=false` and
  confirmation `serve-schema-ready` serves the exact current-main app already
  staged behind maintenance with its app-ready schema marker. The migration is
  a separate, previously authorized operation; this serving dispatch does not
  rerun it and still checks currentness before opening traffic.

## Release components

- `.github/workflows/production-migration-preflight.yml` enters maintenance, stops the old app,
  inspects production read-only, encrypts a database backup, and rehearses its restore and the
  reviewed migration set on disposable PostgreSQL.
- `.github/workflows/production-migrate.yml` verifies the exact signed owner authorization,
  current SHA, selected exact migration manifest and hashes, database identity, backup/restore evidence, and
  writer drain before invoking `scripts/deploy-migrate.sh` over SSH.
- `.github/workflows/deploy-production.yml` has no CI-completion trigger. Manual dispatches require
  successful CI for the exact current-main SHA; recovered-V4 serving has a distinct confirmation
  and never applies Prisma migrations.
- Unified V4 activation/replay was a one-time rollout operation. Its workflow dispatch has been
  removed; guarded cutover and recovery helpers remain available to the retained release paths.
- `scripts/deploy.sh`, `scripts/deploy-migrate.sh`, `scripts/production-traffic-cutover.sh`, and
  their fixed helpers implement the host operations. The SSH workflow sends fixed script
  invocations and validated values; it does not expose a general remote command interface.

Docker socket access is root-equivalent. Keep the SSH private key and production secrets only in
the protected GitHub `production` environment, pin the host's verified SSH fingerprint, and
restrict the release SSH account to the reviewed host. The workflows do not install services,
change GitHub environment settings, or expose secret values in summaries.

## Database and serving boundaries

Ordinary application deployment never starts, creates, recreates, or restarts PostgreSQL and
never changes schema or data. It inspects the existing healthy database and runs read-only Prisma
compatibility checks. Compose commands use `run --no-deps` for tooling and `up --no-deps` for the
app only. A missing or incompatible database blocks the app deployment.

The ordinary deployment path never runs migrations. Read-only compatibility checks block it when
the database is unavailable, the schema is incompatible, or migrations are pending. For an
approved schema cutover, the separate migration flow runs first; its exact-SHA marker keeps the new
app non-serving until V3/V4 readiness. Keep traffic on maintenance from before backup/preflight
through V3 and V4 readiness.

## First install on the verified empty VPS

The owner-only `fresh_empty_install` mode in `.github/workflows/deploy-production.yml` is a separate,
one-time path for `bodycast.ihorhub.eu` on the new VPS at `169.58.239.149`. It requires the exact
current-main SHA and its successful CI, confirmation `initialize-empty-bodycast-db`, that exact app
hostname resolving to the VPS, a clean checkout, no prior `.env`, no BodyCast app/database container or Compose
container, no PostgreSQL volume, no install marker, and a healthy existing Caddy on
`gymbeam-internal`. It does not change Gymbeam services or the old server.

The fixed host script creates a root-only runtime `.env`, starts only PostgreSQL, confirms the
public schema has no tables, applies the exact checked-out Prisma migration tree once, and verifies
every migration name/checksum/state plus empty Profile, Health, Workout, Training, Work, and model
source tables. Only then does it call the existing exact-SHA deploy script to start the app and
publish its route. The ordinary deploy path remains migration-free. A durable one-shot marker blocks
reruns after any attempt; failures preserve the database and marker for read-only diagnosis. Do not
reset the database or retry blindly.

This first launch has no profile or model history, so Unified V4 is **not initialized** and is not
reported as current. The app shell and profile setup are served; V4-dependent outputs remain
unavailable until real profile/source inputs are entered and the normal model initialization and
currentness checks pass. This path is not a replacement for migration/recovery of an existing
database.

If the exact candidate SHA is already healthy and serving with the fixed route and current V4, the
workflow still runs the schema/V4 checks (including building the local migrator tooling image), then
skips app replacement and route changes. This keeps repeated successful CI events idempotent without
claiming the Docker image cache is read-only.

## Imported-data V4 recovery status (historical)

The profile 1 derived-data replay, Unified V4 rebuild and serving cutover were
completed and accepted for exact main SHA
ec204ed5ce6ac3a7c90cacb698577aa3f5fd9061 on 2026-11-27. Check current
production state before any future operation.

Do not repeat the historical replay/cutover sequence as part of an ordinary app
release. The maintenance-no-app-74 mode and its 74-row ledger check belong to
that one-time recovery; they are not generic current-state predicates. For a
new schema change, derive the pending set from the exact candidate Prisma tree
and the database's applied migration ledger. Use the separate migration
preflight, encrypted backup, isolated restore/DDL rehearsal, and exact signed DDL
authorization in [the V5 migration runbook](production-migration-v5-runbook.md).
Do not infer the current migration count from this historical record.

An unknown or partial Training DDL result stops the sequence: keep maintenance active and do not
retry Prisma, apply manual SQL, or automatically roll back. Do not run Prisma commands or
`docker compose up` manually as a substitute for the reviewed release paths.

## Backup and failure handling

`PRODUCTION_BACKUP_ENCRYPTION_KEY` must be the canonical base64 encoding of a random 32-byte key,
available in the protected production environment and in the owner-controlled recovery vault. It
must never appear in repository files, workflow inputs, logs, or plaintext artifacts. The
preflight streams the production `pg_dump` directly into an AES-256-GCM encrypted artifact and
proves decryption, restore readability, schema/history identity, and migration rehearsal against
the isolated PostgreSQL service before authorizing DDL.

The `ddl-started` marker is the irreversible boundary. Before it exists, the migration process
has not begun and the database schema remains at the prior release. Once it exists, assume the
schema may have changed even if Prisma did not visibly start. Keep maintenance active, do not
restart the old app, do not clear the marker automatically, and do not retry migration in place.
Preserve the failed database. Returning to the old app requires the separately reviewed restore
procedure to restore and verify the exact pre-DDL backup into a clean database; app rollback does
not roll back database changes. Without verified restore, leave maintenance active for operator
intervention.

Any failed backup, unavailable key, failed isolated restore, unexpected migration history,
unknown writer, stale SHA, failed signature, partial migration, unhealthy app, or missing V3/V4
currentness/coverage fails closed. Preserve the exact run evidence and stop for an owner-reviewed
recovery decision. Production operations remain separately authorized and are never performed by
CI or ordinary app startup.

For a Blue-Green app-only failure, inspect the disk route, loaded Caddy upstream, and public
readiness before restoring a handoff marker. If the candidate route is confirmed loaded and its
public probes pass, keep the candidate marker and both app slots; a post-cutover cleanup failure
must not roll the marker back to the prior app. A leftover prior-route stage blocks the next slot
rotation until its route state is reviewed and the exact recovery artifact is reconciled.

See [the V5 migration runbook](production-migration-v5-runbook.md) for the exact SQL hashes for each
supported manifest (including the current nine-migration Training set),
database checks, and recovery details.
