# Production release operations

Simplification note (2026-12-17, owner decision, pet project): the release
path no longer enforces these blocking checks: the pre-maintenance topology
blocker, the Training predecessor requirement, the refusal to write a marker
when one already exists, the exact app-ready shape requirement at cutover,
and the no-migrations rule for glossary serving. Where the sections below
describe them as required, the code does not enforce them. Still required:
a database backup before any schema change, checked with `pg_restore --list`,
and an explicit order in the chat for each production operation.

Production serving after the imported-data V4 recovery was accepted on
2026-11-27 at exact main SHA ec204ed5ce6ac3a7c90cacb698577aa3f5fd9061.
Treat this as dated evidence. Before a future operation, verify the current
deployed SHA, route, health, and database migration state. The V4 replay was a
one-time derived-data operation and is not part of an ordinary app release.

The production app workflow is manual-only (`workflow_dispatch`). Ordinary
owner-only, exact-current-main dispatches resolve to the standard blue-green
serving mode. Separately named schema/recovery modes require their own explicit
confirmation and keep maintenance active when the live schema has already
changed and no healthy prior app is available.
The fresh-empty-install workflow enforces owner-only dispatch and exact-current-main
CI for both required workflows. Before using this path in production, the operator
must separately review retained isolated-rehearsal evidence and independent
acceptance; the deploy workflow does not consume those records as automated gates.
Recovered serving never runs
Prisma migrations and keeps maintenance active until the PostgreSQL
currentness fence commits the route. Manual deployment verifies the GitHub
triggering actor against owner ID 126446430.

Historical source note: root candidate commit
`2648cd13a119e368e7c764a742256e4afd08ddf5` (tree
`20ce7cee974087806860dd9672b6e7d963a1775a`). At that source revision, the
fresh-empty-install dispatch mode and host bootstrap script have been removed;
the shared `scripts/production-empty-install-ledger.mjs` remained for CI and
recovered-V4 schema-postflight checks. This is superseded historical evidence,
not the current candidate contract. It does not claim a production deployment
or Phase 1 acceptance. Before any production action,
verify current `main`, its exact successful CI run, and live app, route, and
database state.

Use the manual workflow entrypoints rather than invoking host scripts directly.
For an ordinary release, use `confirm_production_deploy=deploy`,
`non_serving_deploy=false`, and leave all special-mode inputs false. Authorization
must resolve this to `blue-green-serving` before entering the protected production
environment or reading SSH credentials. The workflow input defaults to serving;
`non_serving_deploy=true` is rejected for ordinary releases and is never the
default. Every app deploy requires the full exact current-main SHA and successful
CI for that SHA. Ordinary release preflight and DDL use
their separate manual workflows; see the V5 migration runbook for their exact
confirmation inputs and authorization sequence. The distinct
`fresh_empty_install=true` dispatch performs its own owner-confirmed host and
database preflight, schema baseline, and Prisma deployment in the same workflow.
The ordinary `blue-green-serving` mode reuses the exact-SHA migration-free
candidate path only for its signed run attestation and read-only schema check;
it performs no migrations. It keeps the healthy prior slot serving until the
inactive candidate passes readiness and public probes, then commits the route
atomically and restores the prior route if cutover probes fail.

If an authorized schema migration has already put production into maintenance,
and the old app is not a healthy serving rollback target, use the separate
`serve_schema_ready_release=true`, `non_serving_deploy=false`,
`confirm_production_deploy=serve-schema-ready` path. It stages the exact-SHA
candidate behind maintenance, verifies the migration marker, live schema and
candidate health/readiness, and only then commits the route. This is a
maintenance recovery cutover, not a continuous-availability blue-green release.
Do not route back to an unhealthy or schema-incompatible old app. If a healthy
prior app exists for an ordinary serving release, it must remain serving until
the exact candidate is ready and the atomic Caddy cutover succeeds.

In the **Production app deploy** workflow, enter the full 40-character current
`main` SHA in the required `commit_sha` input. Authorization checks that it
matches both the dispatch SHA and the fetched current `main` tip; a short SHA or
non-main revision is rejected.

Before any app deploy, both exact-current-main-SHA push workflows must be
successful: `BodyCast CI/CD` (`.github/workflows/ci.yml`) and `Production
migration safety CI` (`.github/workflows/production-migration-safety-ci.yml`).
The app deployment workflow checks both runs for the exact SHA; a green result
from only one workflow is insufficient.

The exact-SHA `BodyCast CI/CD` push run builds the production app and migrator
images, labels both with `org.bodycast.release-sha`, and retains one artifact
scoped to the exact workflow run attempt for 90 days. The deploy authorization
selects the successful push run and attempt for the exact SHA and downloads
only that attempt's artifact. The workflow copies it to a per-run temporary
path on the host. `scripts/deploy.sh` loads the archive and verifies the app's
SHA label and immutable Docker image ID before tagging the inactive slot and
starting it with Compose `--no-build`.
Saving and uploading the image artifact are best-effort CI steps so the
image-independent schema-ready serving mode remains available; building and
testing the image remain required. Every mode that consumes the image requires
its exact artifact before SSH, and missing, expired, or mismatched artifacts
stop before host changes. Migration-free serving also verifies the migrator
image's exact release-SHA label and immutable image ID, uses that CI-built image
for the read-only schema preflight, and skips migrator builds on the release
host. The production checkout and image archive are therefore independent of
the host's Docker default-bridge interface. Fresh-empty-install verifies both
images before any schema DDL and removes their temporary SHA tags at exit.
Rerun exact-SHA CI to produce a fresh artifact. Other paths that need a
migrator build retain their existing behavior; the application image is never
rebuilt on the release host.

Owner-confirmed serving modes:

- `serve_online_inbody_expansion=true` with `non_serving_deploy=false` and
  confirmation `serve-online-inbody-expansion` is the narrow continuous-serving
  path for the reviewed additive InBody expansion after its online migration.
  It accepts only the Training session-context V2 `schema-applied` marker,
  performs the normal read-only schema preflight and database identity checks,
  and converts the marker only after the healthy exact-SHA candidate is ready.
  The prior serving slot stays live through the atomic route cutover. Its
  compatibility proof blob-pins the explicitly reviewed exercise-image files;
  every other `src` and `public` tree entry must remain identical to migration
  origin. This is not a maintenance/non-serving deploy.

- `migration_free_serving=true` with `non_serving_deploy=false` and confirmation
  `serve-migration-free` replaces the existing app without running Prisma
  migrations. In the Blue-Green app-only path it verifies database identity,
  schema compatibility and candidate readiness before changing the route; it
  then checks the loaded route and public readiness/auth boundaries immediately
  after publication, restoring the prior route if those probes fail. It does not
  gate app-only availability on Profile 1 model currentness or run replay/
  recalculation. Every migration-free candidate, whether or not its handoff
  marker is present, must serve `/login` publicly and reject anonymous Training
  history access with HTTP 401. Serving requires a healthy Blue-Green candidate
  and the verified prior serving slot; it fails before route mutation if those
  conditions are absent. A completed Auth handoff marker does not require the old
  migration-origin Git commit for app-only compatibility; the live schema and
  candidate health checks provide that proof. The same holds for a Training marker
  once its migrated release is serving (`app-ready`, V2 or V3), so a later release
  may change the app. The exact Auth predecessor check
  remains limited to the separate legacy Training DDL handoff. The prior app
  remains available as the rollback target. Any required data recovery is a
  separately authorized operation.
- `serve_schema_ready_release=true` with `non_serving_deploy=false` and
  confirmation `serve-schema-ready` serves the exact current-main app for the
  previously authorized schema change. For the Training session-context
  manifest, this one dispatch loads the exact-SHA CI image, stages its
  worker-disabled candidate behind confirmed maintenance, verifies the
  migration-free attestation, database identity, schema, app readiness and
  public Auth boundary, then commits the route and worker handoff. The captured
  prior app stays running but detached from PostgreSQL until the candidate
  route and worker are confirmed. If any post-DDL candidate gate fails, traffic
  remains in maintenance and the prior app stays isolated for the reviewed
  database cutback path; it is never reattached to a potentially incompatible
  schema automatically. Other manifests retain their existing serve flow.
  For the Training session-context manifest, serve the exact migration SHA through this schema-ready
  path. A healthy candidate writes the exact V2 `app-ready` marker, and the cutover accepts that marker
  only when its SHA matches the authorized migration SHA. A descendant docs-only commit is not needed.
  If a prior failed attempt left a different marker state, stop and follow the recorded marker recovery
  evidence; do not edit the marker by hand.
- `serve_recovered_v4=true` with `non_serving_deploy=false` and confirmation
  `serve-after-current-v4-recovery` is reserved for an already completed,
  separately authorized no-app V4 recovery. It does not run Prisma migrations;
  it requires the recovery evidence and the currentness fence before traffic.

## Release components

- `.github/workflows/production-migration-preflight.yml` is manually dispatched with `release_sha`,
  `manifest_id`, and `confirm_production_preflight=maintenance-backup-restore`. It enters
  maintenance and drains application writers. For the exact Training
  session-context manifest it preserves the captured healthy app container but
  disconnects its PostgreSQL network only after the Caddy maintenance reload
  completes its bounded graceful request drain and three consecutive
  read-only PostgreSQL transaction polls are idle. A drain timeout keeps the
  old app connected and blocks migration. Other manifests stop the old app as
  before. It then
  inspects production read-only, encrypts a database backup, and rehearses its restore and the
  reviewed migration set on disposable PostgreSQL. A manifest selects a reviewed schema contract;
  dynamic manifests derive the pending migration names and digest from the exact release tree and
  applied database history.
- `.github/workflows/production-migrate.yml` is manually dispatched with `release_sha`,
  `manifest_id`, and `confirmation=MIGRATE_PRODUCTION:<sha>:<pending-set-digest>`. It verifies
  the exact signed owner authorization, current SHA, selected exact migration manifest and hashes,
  database identity, backup/restore evidence, and writer drain before invoking
  `scripts/deploy-migrate.sh` over SSH. The pending-set digest must
  match the exact preflight result; set `confirm_profile_one_ownership_backfill=true` only for an
  explicitly authorized Auth manifest ownership backfill.
- `.github/workflows/deploy-production.yml` has no CI-completion trigger. Manual dispatches require
  successful CI for the exact current-main SHA; recovered-V4 serving has a distinct confirmation
  and never applies Prisma migrations.
- Unified V4 needs no release step: the refresh worker moves a profile that is still on V3 during its
  next recalculation. The activation workflow dispatch has been removed; guarded cutover and recovery helpers remain available to the retained release paths.
- `scripts/deploy.sh`, `scripts/deploy-migrate.sh`, `scripts/production-traffic-cutover.sh`, and
  their fixed helpers implement the host operations. The SSH workflow sends fixed script
  invocations and validated values; it does not expose a general remote command interface.

The release host must provide the dedicated `CADDY_ROUTES_PATH` directory mounted for the live
`gymbeam-caddy` route. Before release, inspect the container mounts and verify that `/run/caddy-admin`
resolves to a host path containing the `admin.sock` Unix socket. The route helper reads the loaded
upstream through that socket and fails closed if the mount is missing. The on-disk route alone is not
proof of the route currently serving traffic. Missing/ambiguous route or admin mounts block release;
this is a host prerequisite, not evidence that a particular production host currently satisfies it.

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
approved schema cutover, the separate migration flow runs first and marks the exact app SHA ready
for an explicitly selected serving dispatch. `serve_schema_ready_release` serves after the
app-ready schema and application checks; it does not wait for Profile 1 V3/V4 currentness. The
separate `serve_recovered_v4` mode requires the V4 currentness fence. Keep traffic on maintenance
from before backup/preflight through the selected serving gate and cutover.

## Fresh empty PostgreSQL installation

In the current candidate, select `fresh_empty_install=true` with
`non_serving_deploy=false` and the distinct confirmation
`initialize-empty-bodycast-db`. The manual workflow checks owner identity, exact
current `main` SHA, successful push CI for both required workflows, and the
protected production environment. It acquires the existing release lock before
host mutation, verifies the fixed VPS/hostname and loaded Caddy route, and only
then runs `scripts/production-empty-install-host.sh`.

The host path refuses an existing `.env`, prior one-shot marker, BodyCast
containers/Compose project/database volume, or existing BodyCast route. It
generates runtime secrets only after these checks; the only profile setting is
ordinary public registration with Profile 1 bootstrap disabled. The migration
container verifies the exact schema artifact and pristine database, host `psql`
applies that artifact transactionally, and standard Prisma commands resolve the
represented historical prefix and deploy newer migrations. The initial schema
contains no users or profiles. The app is served only after migration ledger
verification and application health checks. This candidate path has not been
run against production and is not accepted until its isolated rehearsal and
independent audit pass.

## Isolated deployment rehearsal

The isolated rehearsal is a candidate-only gate for the current deploy path. It
does not authorize production deployment, production DDL, or production route
changes. It may use the existing VPS only when the rehearsal account, rootless
Docker daemon, files, network and loopback route are isolated as described
below. The workflow keeps the production deploy and migration authorization
paths separate.

Dispatch `.github/workflows/deploy-rehearsal.yml` manually from canonical
`main`, as owner ID `126446430`, with `confirm_rehearsal=rehearse-isolated-deploy`
and the full 40-character `commit_sha`. The candidate SHA must still equal the
workflow SHA and fetched current `main` immediately before host access. The
workflow requires successful exact-SHA `BodyCast CI/CD` and migration-safety
CI push runs for the candidate. It identifies the candidate image artifact from
that exact run attempt and reuses the image artifact from successful exact-SHA
`BodyCast CI/CD` for the immediate parent. Both artifacts are bound to their
own CI run, attempt, and source SHA, and use the CI workflow's 90-day retention;
the rehearsal does not rebuild or republish the parent image. After the pinned
SSH host confirms that the rehearsal account is idle, it obtains each
short-lived, artifact-scoped GitHub download URL only when the host requests
that artifact, then sends the URL and its GitHub SHA-256 through the encrypted
SSH stdin channel. The host downloads the two exact artifacts directly from
GitHub storage, checks the artifact digest, and extracts only the expected
image archive. The GitHub token and signed URLs are not written to logs or
passed as process arguments. Missing, expired, or mismatched artifacts stop the
run before rehearsal startup. The host
wrapper rechecks that the supplied base is the candidate's immediate parent
and that the current `main` tip is still the candidate. The full isolated
rehearsal runs for schema-changing candidates as well as app-only candidates.
Choose `scenario=full` for the complete acceptance run. For focused follow-up,
the same workflow accepts `scenario=migration`, `scenario=failures`,
`scenario=cutover-rollback`, or `scenario=worker-handoff`. Each uses the same
owner/current-main/exact-CI, OIDC, pinned host, isolated rootless Docker,
fresh-install app/Auth setup, HTTPS probes, write capture, cleanup, and
evidence verification. `migration` runs the populated backup/restore,
controlled-failure, forward-recovery, and raw/provenance checks; `failures`
runs all four readiness/start/interruption cases; `cutover-rollback` runs the
candidate-write and route rollback case; `worker-handoff` runs HealthSync and
Training queue ownership in both slot directions. The runner validates and
uploads only the selected slice's evidence. A focused run cannot claim skipped
scenarios passed; use `full` when the complete acceptance matrix has no current
applicable evidence.

Configure the protected GitHub environment `bodycast-rehearsal` with these six
secrets: `REHEARSAL_SSH_PRIVATE_KEY`, `REHEARSAL_SSH_HOST`,
`REHEARSAL_SSH_PORT`, `REHEARSAL_SSH_HOST_FINGERPRINT`,
`REHEARSAL_SSH_USER`, and `REHEARSAL_SSH_DEPLOY_PATH`. The SSH user must be the
unprivileged, non-root `bodycast-rehearsal` account. Pin the verified host key
fingerprint; the host can be the existing VPS only if the account and daemon
isolation below are in place. Use a clean canonical BodyCast checkout under
that account's home. The workflow updates it to the exact candidate only after
checking its canonical origin, clean status, current `main`, and parent SHA; it
does not overwrite dirty or untracked work.

The rehearsal account must use its own rootless Docker daemon. Its
`DOCKER_HOST` is the account-owned socket at
`$XDG_RUNTIME_DIR/docker.sock` under `/run/user/<uid>`. The account must not
belong to the host `docker` group or have access to the rootful host Docker
socket. `docker info` must report rootless mode, and the canonical Docker data
root must be under the rehearsal account's home. Before starting containers,
the wrapper verifies that any leftovers belong to fixed rehearsal resource
names, removes only those known containers/networks and the dedicated synthetic
PostgreSQL volume, then confirms the daemon is empty. Unknown resource names
block cleanup without deleting anything. It also requires at least 4 GiB
available memory, at least 20 GiB available disk on the shared home/Docker
filesystem after stale-resource cleanup, and at least two CPUs. Before
transfer, the remote runner verifies that its cache shares that filesystem
and requires a 10 GiB disk reserve plus a 900 MiB temporary image-cache
allowance. After transfer, the host rechecks the 10 GiB reserve, cleans known
stale resources, then requires 20 GiB before starting the rehearsal.
Each compressed artifact and extracted Docker image archive is capped at 300
MB, limiting temporary cache use to 900 MB. After known stale resources are
removed, the wrapper requires at least 20 GiB free on the shared home/Docker
filesystem, then rechecks free space every two seconds while loading images,
building the migrator, bootstrapping PostgreSQL, or running apps. It allows up
to 10 GiB of rehearsal growth while preserving a 10 GiB reserve. This measured
growth bound counts concurrent writes by other processes on that filesystem;
it is not an OS filesystem quota. Each deployment attempt runs in
its own session/process group; on a detected breach the guard terminates that
exact group and waits for it to exit. It also stops and checks the remaining
rehearsal-owned process tree
from the leaves upward, covering Docker CLI plugins, migration subprocesses
and runtime preparation commands before it kills remaining running containers
and signals the entrypoint. If process inspection fails or a writer cannot be
confirmed stopped, cleanup preserves rehearsal resources and evidence rather
than deleting a volume under a possible writer. Successful or
confirmed-overrun cleanup removes only the
isolated containers, networks and synthetic database volume, prunes unused
images/build cache, and reports the post-cleanup free-space check. Failure logs
remain available for diagnosis.
Successful cleanup also prunes that daemon's unused images/build cache. The cache,
runtime state, route files, Caddy data and per-run workspace are kept under that
home. The app is
bound only to a dynamically selected `127.0.0.1` port with `APP_HOST=localhost`.
The app and database remain on Docker internal networks without host-published
ports. Rootless Docker does not publish a host port for a container attached
only to an internal network, so the rehearsal Caddy also joins a separate
publish bridge with IP masquerading disabled; its HTTPS port is still bound
only to loopback. This does not change the production Caddy route.

The workflow mints only the `bodycast-isolated-rehearsal` OIDC audience under
the `bodycast-rehearsal` environment. The host verifies the signed rehearsal
workflow identity, exact SHA, run and attempt using its separate rehearsal
policy. It does not reuse the production deploy audience or authorize
production DDL.

The wrapper loads the exact parent-source build and candidate-CI images into the
isolated daemon and checks their release-SHA labels. It creates a new synthetic
PostgreSQL installation with generated local credentials, applies the checked-in
empty-install baseline and bootstrap, then starts the immediate-parent app as
the initial serving slot. A private Caddy container serves that app on the
loopback-only port. The real app deploy and Blue-Green cutover scripts then
stage the exact candidate, publish the rehearsal route, and verify the loaded
upstream, candidate image SHA and `/login` response through `localhost`. The
bootstrap and all database operations are confined to this new synthetic
database in the rootless daemon; no production database credentials or data are
used.

Each full rehearsal starts its disposable PostgreSQL from the checked-in
79-migration empty-install baseline. The candidate migrator applies the
remaining migrations from the exact candidate tree before either app slot
starts; the immediate-parent app and candidate app then run against that
resulting schema. A Prisma diff therefore does not skip the app/cutover
rehearsal. Populated historical-upgrade and encrypted backup/restore behavior
remain covered by the exact-SHA migration-safety CI integration jobs; this VPS
path does not invoke production migration authorization or mutate production.

The full rehearsal consumes seven distinct OIDC attestations within the same
owner-dispatched run. `failures` consumes four, `cutover-rollback` one,
`worker-handoff` two for forward and reverse deployment, and `migration` none.
The full run first stops only the exact candidate container during
readiness and proves the parent route/app remain healthy, then injects a
candidate Compose start failure before a container exists and proves that the
parent route/app remain healthy and no candidate is left behind. It next
disconnects only the candidate from its isolated database network and proves
database-backed readiness fails closed while the database and parent app remain
healthy. It interrupts the exact cutover shell with TERM after Caddy loads the
candidate route; the cutover handler and route reconciler must restore the
healthy parent route, preserve the parent as worker owner, leave candidate
workers disabled, and clear recovery marker/staging files. It then exercises
an ambiguous Caddy reload result: the real reload activates the candidate
route, the candidate accepts a Training session through public HTTPS, and the
shim reports a non-success status. The deploy path must restore the parent
route; the exact parent app reads the same session back within 30 seconds. A
successful automatic restoration may leave no unresolved-route marker; route
reconciliation may then be a no-op, but the parent must still be verified as
current-serving with no staged route files before the next rotation. A staged
route without its marker remains fail-closed unless every staged file is the
exact production serving route, the live route and loaded Caddy upstream both
resolve to that same production slot, and public health/readiness passes. Under
the release lock, that narrowly verified state can remove only those unserved
production route stages. Candidate, maintenance, malformed, or mismatched route
state stays blocked for explicit reconciliation. Only after that does the rehearsal
complete a BLUE-to-GREEN deployment and a healthy GREEN-to-BLUE slot rotation.
A synthetic
PostgreSQL write ledger uses the existing empty-install `HealthCheck` table,
so rehearsal adds no schema objects. It records committed writes throughout the
successful slot rotations; the wrapper checks the persisted row count/fingerprint
and requires writes during both rotations. One-second HTTPS probes run
continuously through the transitions; acceptance requires every sampled status
to be HTTP 200, strictly increasing timestamps, and no interval over the
owner-approved 10,000 ms maximum.
The one-second sleep is an implementation cadence, not an additional
acceptance threshold; longer intervals are accepted up to that maximum.
Probe timestamps are integer epoch milliseconds, and both the host wrapper and
workflow validator compare integer gaps so a gap above 10,000 ms cannot pass
through floating-point rounding.
The rehearsal also creates one pending synthetic user and verification token in
the disposable database, completes the public email-verification callback and
password-setup flow, then signs in through the public account API. It checks the
callback-created session before login, then confirms the authenticated session
survives each slot rotation. It signs that session out and confirms it is no
longer returned. The evidence archive records only phase, HTTP status, and
outcome; it contains no credentials or cookie values.

During the run, the wrapper records timestamped host CPU count/load, available
memory and home-disk space, disk I/O counters, host OOM count and systemd
service states. Isolated service-container samples include Docker state/status
and CPU, memory, network I/O, and block I/O for running containers. Synthetic PostgreSQL telemetry includes database
size, current and maximum connections, and `HealthCheck` row count. Transient
Compose one-off tool containers are excluded; they do not represent serving
apps or workers.
The full evidence artifact contains these runtime samples along with
`continuous-probes.jsonl`, `concurrent-writes.jsonl`,
`deployment-windows.tsv`, `healthcheck-ledger.tsv`, `runtime-telemetry.jsonl`,
`auth-session-results.tsv`, `rollback-write-results.tsv`, `readiness-rollback.tsv`,
`candidate-start-failure.tsv`, `database-readiness-failure.tsv`,
`interrupted-cutover.tsv`, `worker-handoff.tsv`, `populated-migration.tsv`,
and `summary.json` as `rehearsal-evidence.tar.gz`.
Focused artifacts contain shared probe, write, persisted-row, telemetry, Auth
and summary evidence plus only the selected scenario's evidence. They omit
files for scenarios that were not run. The migration packet adds
`populated-migration.tsv`; the failure packet adds the readiness, candidate
start, database-readiness and interrupted-cutover records; the rollback packet
adds `rollback-write-results.tsv`; the worker packet adds its two slot windows
and `worker-handoff.tsv`.

The host entrypoint remains `scripts/deploy-rehearsal.sh`; the existing
`deploy-rehearsal.yml` workflow invokes `scripts/deploy-rehearsal/workflow-runner.sh`
for exact-artifact authorization, secure URL handoff, OIDC streaming, and
evidence verification, then the fixed host wrapper runs the entrypoint. The entrypoint sources focused
modules under `scripts/deploy-rehearsal/`: `environment.sh` prepares the
rootless host, Caddy, and disposable app/DB; `migration.sh` runs the populated
upgrade/recovery; `runtime.sh` provides Auth, probe, write, and deploy helpers;
`failure-scenarios.sh` exposes readiness, candidate-start, DB-readiness, and
interrupted-cutover scenarios; `cutover-rollback.sh` handles the candidate-write
rollback; `worker-handoff.sh` covers queue ownership and forward/reverse slot
rotation; `evidence.sh` verifies the packet; and `cleanup.sh` owns teardown.
These files declare callable functions; they do not create a second workflow or
run at source time. Each scenario function can be invoked separately after the
same isolated runtime prerequisites are ready. Deployment scenarios must use
`run_attempt`, which requests its exact protected OIDC token over the existing
workflow stdin channel. Do not call them against production or bypass that
channel. The migration function requires the isolated Compose DB to be healthy,
the internal network and exact CI images to be present, and takes the exact
candidate/base SHA, workflow run/attempt, evidence directory, and
`psql --version`. The workflow verifies the archive SHA-256 and uploads it as a
retained workflow artifact; it
suppresses the base64 transfer chunks from job logs. Review the downloaded
archive and its SHA-256 before accepting the run. A `REHEARSAL_RESULT=PASS`
line alone is not the evidence packet. The workflow captures the archive before
the wrapper removes the disposable database, containers, network, secrets, and
per-run host files. Attestation replay hashes remain in the private clone
metadata; loaded images may remain in the isolated rootless daemon.

Keep the workflow run ID and attempt, candidate/base SHAs, linked CI runs, and
full job logs as rehearsal evidence. A successful host run emits
`REHEARSAL_RESULT=PASS` and `REHEARSAL_CLEANUP=complete`; the workflow removes
the temporary image archives. Success cleanup removes the rehearsal
containers, volumes, network and per-run files. Loaded or built images can
remain in the dedicated rootless daemon. On failure, the wrapper removes its
temporary `.env` and token but preserves the per-run evidence directory and
may leave Docker resources for diagnosis; preserve the logs and evidence.
Before a later rehearsal, the wrapper verifies the dedicated rootless daemon
identity and cleans only recognized rehearsal resources. It preserves prior
per-run evidence directories; unknown Docker resources block the run without
cleanup.

No VPS rehearsal is accepted by documentation, static checks, or a started
workflow. Acceptance requires a completed run of this workflow against the
isolated host and an independent audit of the run evidence. This section is a
procedure, not run evidence or a deployment or verification claim.

## Historical fresh-install blocker (superseded)

The earlier host implementation attempted the full migration tree on an empty
schema, but the
immutable `20261027120000_auth_multiuser` migration requires the historical `Profile 1`
row before performing ownership backfills. The CI rehearsal seeds a synthetic Profile 1
after its legacy migration baseline, so it does not prove the empty-schema path. An
isolated rerun on candidate SHA
`5d658407cccedee5df3668669963d117000750fb` used `npm run prisma:migrate:deploy` against a tmpfs-only
PostgreSQL container using the CI-pinned image, database `bodycast_phase1_auth_empty_install_test`,
role `bodycast_test_runner`, and host port `55448`. It found 79 migrations and stopped at this
migration with Prisma `P3018` / PostgreSQL `P0001` before applying this migration's DDL. This is
failure evidence, not acceptance evidence.

Candidate `2648cd13a119e368e7c764a742256e4afd08ddf5` temporarily removed the
empty-install workflow input and deploy-gate path and deleted the former host
bootstrap script. This failure record is superseded by the current candidate
owner-gated path above. Do not invent demographics,
edit applied migration history, use a real user's profile as a placeholder, mark migrations applied,
or retry a partially failed database. Preserve any future failed isolated database and its evidence
for diagnosis. No production empty-install success is claimed.

For an exact candidate SHA already healthy and serving, deployment still runs the database/schema
preflight and confirms the exact app image, route, public probes, and current-main SHA. It then skips
app replacement and route changes. This keeps repeated successful CI events idempotent without
claiming the Docker image cache is read-only.

## Blue-Green worker ownership (Stage 1E accepted)

Before rotation, the serving app may be the sole worker owner. The candidate starts with
`BODYCAST_DISABLE_BACKGROUND_WORKERS=1`; readiness checks confirm the exact app image/SHA and one
healthy app/DB container and configured worker owner. `/api/readiness` checks database connectivity
with `SELECT 1`; it does not observe a background worker's polling loop. A healthy worker sidecar
therefore proves its app process and database connection are ready, not that it has claimed or
completed work. Worker liveness is a separate rehearsal gate: use synthetic queued work in the
isolated database for both the HealthSync and Training queues. For each queue, verify
`completedGeneration == requestedGeneration` and that `leaseToken` and `leaseUntil` are cleared.
Lease expiry and retry attempts are allowed; the acceptance is one completed generation with no
pending work, not exactly-once execution. Never create probe jobs in production data. After candidate
readiness, Caddy switches to the candidate first and the loaded
route and public probes are checked. The previous app or sidecar remains the owner until handoff
begins. Once it is demoted or stopped, there may be a short interval with no worker owner while the
candidate sidecar starts and becomes healthy. Scheduled or queued jobs may therefore start later than
usual; do not start another worker manually during this interval.

The isolated worker-handoff rehearsal creates 31 deterministic synthetic HealthSync observations
through the normal profile API-key and sync endpoints, initializes the test profile from that
history, then creates and finishes one dynamic Training session through the normal Training APIs.
The bounded history gives the test model a published date for the Training worker's Active Energy
convergence prerequisite; it is synthetic rehearsal data, not a product formula or production data.
The setup runs after the prior owner is demoted/stopped and before the exact candidate sidecar starts.
Evidence records both requested generations, the candidate worker SHA/health, worker start/completion
events, cleared leases, and the persisted Health and Training source rows. Retry attempts may exceed one.

The fixed `bodycast-app-worker-prod` sidecar runs on the private `backend` network with no public
route or published port. In steady state, both app slots have workers disabled and this sidecar is the
sole owner. Reverse rotation uses the same sequence with the target slot's immutable image and SHA.

If handoff verification fails after route publication, stop and verify the candidate sidecar first
when it was started, restore and verify the previous owner from its exact image/SHA, then restore and
verify the saved prior route. If the previous app could not be demoted, no candidate sidecar was
started: restore and verify that app owner before restoring its route. If stopping or restoring an
owner is uncertain, the script retains route evidence and any slots that still exist, then blocks
automatic reconciliation. Verify each slot's container identity, immutable image/SHA, health, and
worker role before assuming that either slot remains a usable rollback target; do not start workers
manually, remove slots, rewrite markers, or retry blindly. A
pre-route candidate failure leaves the serving app and its ownership in place. Durable job state
remains in PostgreSQL, though an in-flight job may be delayed until its lease expires. Stage 1E was
accepted on `62c9c59e269a9e4dbf777c00a576bbb6981ebddd`; isolated rehearsal run `46809024032`
succeeded on that exact SHA. This records the accepted worker-ownership path and rehearsal evidence;
it is not a production deployment record.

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
Preserve the failed database and use the owner-dispatched
`.github/workflows/production-database-cutback.yml` recovery path:

- `source-app-only` serves the captured source app only after the workflow verifies the captured
  database identity, migration history, schema inventory, and compatibility digests and passes its
  writer-drain checks. It does not restore the database or perform DDL; after serving resumes, the
  app can make normal application writes.
- `database-and-app` restores and verifies the signed exact pre-DDL backup into a clean database,
  then serves the verified source app.

Neither mode is an automatic rollback or permission to restart the old app manually. Without the
matching owner dispatch and verified recovery evidence, leave maintenance active for operator
intervention.

To dispatch the reviewed cutback workflow, select `main` and provide all four
inputs: the full current `main` SHA as `current_main_sha`, the failed migration
workflow run ID as `failed_migration_run_id`, the matching `recovery_mode`, and
the exact confirmation for that mode. Use `source-app-only` with
`RECOVER_PRE_DDL_SOURCE_APP`; use `database-and-app` with
`RESTORE_PRE_DDL_DATABASE`. The workflow also requires owner dispatch and both
successful exact-SHA CI runs. Do not retry a failed recovery dispatch by guess;
inspect its run and evidence first.

Any failed backup, unavailable key, failed isolated restore, unexpected migration history,
unknown writer, stale SHA, failed signature, partial migration, unhealthy app, or missing V3/V4
currentness/coverage fails closed. Preserve the exact run evidence and stop for an owner-reviewed
recovery decision. Production operations remain separately authorized and are never performed by
CI or ordinary app startup.

For a Blue-Green app-only failure, inspect the disk route, loaded Caddy upstream, and public
readiness before restoring a handoff marker. If the candidate route is confirmed loaded and its
public probes pass, retain the candidate marker if present, any surviving app slots, and route
evidence; a post-cutover cleanup failure must not roll the marker back to the prior app. Verify each
slot's container identity before treating it as a rollback target. A leftover prior-route stage blocks
the next slot rotation until its route state is reviewed and the exact recovery artifact is reconciled.

After every committed Blue-Green release the previous slot is detached from PostgreSQL and stopped, so it
holds no memory and cannot run old code against a changed schema. The container and its image stay. To
roll back to it, first run `docker network connect bodycast-backend-prod <slot>` and `docker start <slot>`,
wait for `/api/readiness` inside the container, and only then switch the route. The same step removes
older BodyCast release images: the newest two app and migrator images and every image a container uses stay,
and images of other projects are never touched.

The app and worker containers have a memory limit and rotated logs (`docker-compose.prod.yml`). The database
container has neither on purpose: changing its settings recreates it.

See [the V5 migration runbook](production-migration-v5-runbook.md) for the exact SQL hashes for each
supported manifest (including the current nine-migration Training set),
database checks, and recovery details.

## Database role of the site

The site and its worker sign in as `bodycast_app`. This role reads and writes rows; it cannot change tables, read files of
the server or create roles. Migrations, backups and the release tooling keep the owner role from `DATABASE_URL`.

The role is made once by hand, and its grants are repeated after a restore, because dumps carry no privileges:

```sql
-- once: CREATE ROLE bodycast_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '...';
GRANT USAGE ON SCHEMA public TO bodycast_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bodycast_app;
REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM bodycast_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO bodycast_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bodycast_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO bodycast_app;
```

Run it as the owner role, so that the default privileges cover the tables of later migrations. The address with this role
is `BODYCAST_APP_DATABASE_URL` in the production `.env`. Without that line the site uses `DATABASE_URL`, as before: this is
the way back if the role ever lacks a right.

## Proxy log redaction for the MCP connector

The calorie diary's MCP connector is served at `/mcp/<agentKey>`, so the request path is a secret. The application never
logs it. The reverse proxy (the shared Caddy container) writes no access log for the BodyCast site, but Caddy's **error** log
records the request `uri` whenever the proxy fails (for example, while the upstream is restarting). The shared Caddyfile
therefore carries one named global log that redacts the connector path in those entries and leaves every other log alone:

```caddyfile
{
	log bodycast_mcp_redact {
		output stderr
		include http.log.error
		format filter {
			wrap json
			request>uri regexp "^/mcp/[^?]*" "/mcp/REDACTED"
		}
	}
}
```

Checked with `caddy:2` (v2.11.9): with the block, an error entry for `/mcp/<key>` reads `"uri":"/mcp/REDACTED"`, other paths are
unchanged, and the default log (startup, TLS, admin) is untouched. A site-level `log` directive does **not** do this: it filters
only the access log and leaves the error log unfiltered. Do not add an access log to the BodyCast site without the same
filter. After any change to the shared Caddy configuration, validate and reload it, and probe a failing upstream to confirm no
`bc_agent_` string reaches `docker logs`.

### Legacy containers without Docker healthchecks

The release tooling can probe readiness for the pinned legacy image when Docker has no healthcheck. The probe checks the running container identity and its readiness response. New containers must provide Docker healthchecks. Keep release checks focused on actual release requirements and remove redundant gates as the supported paths change.
