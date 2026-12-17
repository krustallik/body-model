# Signed history-evidence predecessor for non-Training DDL

Status: proposed design; no implementation or release authorization. The live-state
facts below are supplied observations, not verified by this design exercise.

## Problem

The two pending migrations are not Training DDL: one adds a nullable
`CalorieAgentKey.sealedToken` column and the other deletes US-unit rows from
`food_catalog_portions`. The reported migration history is complete except for
those two migrations, with no unfinished or rolled-back rows. The current
predecessor gates require a Training-compatible V3 `app-ready` marker that cannot
be produced for the reported live app: the retained marker is glossary V2
`schema-applied`, while the app and public route have moved on.

## Why this is not a bypass

The marker is durable lineage and recovery evidence, not merely a flag to be
cleared. Bypassing any gate would remove some combination of exact predecessor
comparison, authenticated run provenance, database and schema currentness,
concurrent-writer exclusion, atomic DDL boundary, and safe serving/rollback
checks. A single-site exception would allow execution to progress with no shared
proof at the other sites, potentially stranding the system after irreversible
DDL; that is worse than today's safe refusal. The proposed transition adds a
specific, independently verified predecessor, without claiming the old marker
was `app-ready` or changing the meaning of Training V3.

## Evidence and admission

Introduce a versioned **history-evidence-predecessor-v1** record, with a
domain-separated canonical encoding, strict schema, size limits and a SHA-256
digest. It is an alternative predecessor proof only for a separately reviewed
manifest and the exact two pending migrations described here. Unknown fields,
versions, modes, migration names or SQL hashes fail closed. It does not assert
that complete history alone proves app/schema compatibility, and cannot admit
Training DDL or extend the existing online InBody exception.

The record contains the following independently sourced fields:

| Field | Source and validation |
| --- | --- |
| Live app SHA and route identity | Captured healthy container's immutable image ID, release label, slot/container identity, and loaded Caddy upstream, cross-checked against the public route and readiness before maintenance; include database identity. A disk route alone is insufficient. The reported app `5361c317` and public candidate `570fe792` are distinct observations: resolve which exact container serves the loaded route and capture both identities; an unresolved discrepancy blocks admission. |
| Prior marker | Exact regular-file bytes, canonical encoding and SHA-256, including its parsed version, manifest, state and release SHA; read from the protected marker location without following symlinks. The observed glossary V2 `schema-applied` marker is eligible only after all other evidence checks. |
| History | A consistent read-only `_prisma_migrations` snapshot: sorted successful applied names and checksums, unfinished and rolled-back counts, and a digest over the canonical complete rows. Require zero unfinished/rolled-back, no duplicate, unknown, missing or checksum-mismatched applied migration, and every release-tree migration accounted for as applied or pending. Compare against exact release-tree SQL bytes. |
| Schema signature | Versioned canonical catalog inventory and digest for `CalorieAgentKey` and `food_catalog_portions`, including columns, types, nullability, defaults, constraints, indexes and relevant dependencies. The reviewed expected pre-migration signatures must match exactly, including absence of `sealedToken`; reject unknown or incomplete inventory. Rehearsal verifies the expected post-migration schema and data effects. |
| Pending set | Ordered migration names and exact SQL checksums from the release tree, and the existing canonical pending-set digest. Require precisely the two named migrations and no others. Record the reviewed predicate and expected affected-row count for the portion delete from the same snapshot; recheck it before DDL. |
| Release and ancestry | Full release SHA from exact current canonical `main`, verified exact-SHA CI and immutable tree identity; full live app and marker origin SHAs, plus independently verified Git ancestry of both to the release. Preserve the actual commit objects/proof inputs and fail on missing/shallow history. A signed boolean alone is not proof. |
| Run and lifetime | Preflight workflow identity, run ID and attempt, snapshot time, issue/expiry times, random nonce, artifact IDs and digests, migration workflow run ID and attempt, owner authorization ID, manifest, execution mode, and backup/restore and rehearsal evidence digests. |

The preflight workflow captures marker and topology without admitting them, then
reads history and schema, validates the complete combined snapshot and performs
the encrypted backup and isolated restore/rehearsal. It publishes immutable,
run-scoped evidence; it does not sign a DDL authorization at capture time. The
protected **production-migrate** workflow verifies that exact successful
preflight and artifact, owner confirmation, exact current main and CI, then
issues and Ed25519-signs the record alongside the existing separately signed
DDL authorization. Recommendation: use the existing production migration
signing key held in the protected GitHub `production` environment, with its
allowlisted public verification key in
`scripts/production-migration-verification-keys.json`, under a distinct domain
and purpose. The owner must decide key ownership and storage before implementation;
no private material belongs in artifacts, arguments, logs or the repository.
Signing cannot be delegated to untrusted preflight input. The existing signer
already limits authorization to one hour from both snapshot and issue
(`scripts/production-migration-sign.mjs:121`); recommend the same maximum for
this record, with an owner decision required.

Bind the authorization to the record digest; bind the record to the previously
allocated authorization ID, exact preflight run/attempt and artifact, and the
specific migration run/attempt and nonce. This ordering avoids circular digests. The
host verifies signature, key ID/purpose, canonical encoding, all bindings,
expiry and clock validity, and independently recomputes ancestry and the current
marker, app/route, database identity, history, schema, pending digest and delete
count under the existing release lock and writer-drain fence immediately before
the handoff. Any mismatch or inability to prove a value stops before DDL. At the
atomic marker handoff the writer itself verifies the signed record and expected
authorization, rereads exact marker bytes under its marker lock immediately before
rename, and retains the evidence digest in durable lineage. No caller-supplied
boolean or digest alone authorizes replacement. Retain the immutable evidence and
exact predecessor bytes as recovery evidence, never as a mutable marker backup.

Preflight and migration continue to share the workflow concurrency group and host
release lock. A second preflight/run does not overwrite the first evidence or
marker and cannot supersede an active or interrupted handoff: it waits or fails.
Once no handoff is active, a new run creates a new run/attempt and nonce and
fresh snapshot, backup and rehearsal; an older record cannot be used by that
run. A consumed nonce/authorization is durably bound to the `ddl-starting`
transition; an interrupted or ambiguous transition blocks replay and requires
the existing recovery process, not automatic replacement. No race between
final database recheck and marker write may release the release lock or writer
fence.

## Changes at each gate

* **Preflight workflow** (`.github/workflows/production-migration-preflight.yml:449`):
  capture the marker as untrusted raw evidence before history, defer admission
  until the history/schema/topology snapshot is complete, and carry the combined
  record through immutable preflight, backup and rehearsal evidence. Keep the
  existing Auth/Training path, ancestry, owner, exact-SHA and restore checks.
  This resolves the ordering gap without interpreting an old glossary marker as
  proof of the current app.
* **Marker writer** (`scripts/production-release-marker.mjs:177`): add one
  named, exact-scope signed-history transition, with verification and locked
  compare-and-replace described above. Keep the existing no-marker and Training
  transitions, durable `ddl-starting`/spawn boundary, atomic write and fsync.
  The existing writer rejects an unnamed transition at lines 189–203.
* **Predecessor validator** (`scripts/production-schema-deploy-handoff.mjs:839`):
  retain its Auth/Training V3 checks unchanged; add a separate history-evidence
  validator and explicit dispatch, never make the Training validator accept
  glossary V2 as V3. Validate signed facts, schema and ancestry against their
  owning evidence and preserve existing compatibility rules.
* **Traffic cutover and pre-maintenance** (`scripts/production-traffic-cutover.sh:1411`,
  `:1427`, `:1997`, `:2012`): the glossary branch already admits a V2
  `schema-applied` marker for a migration-free serving lineage; the adjacent
  Training branch requires V3 `app-ready`. The pre-maintenance snapshot also
  currently insists on Auth/Training V3 before reading history. Add a scoped
  provisional capture and require a complete validated read-only combined
  snapshot before maintenance, then complete signed evidence before DDL; do
  not weaken either existing serving branch. For the new post-DDL path, design
  an explicit history-evidence handoff bound to the new `schema-applied` marker,
  exact candidate, postflight schema and candidate readiness, with the same
  route, auth, database, worker and rollback fences as the selected serving mode.
  It must not infer `app-ready` from the predecessor. The existing Training
  same-SHA V2-to-V3 limitation is documented in
  `docs/development/production-deploy.md:138`; keep it intact until a separately
  reviewed new serving contract resolves it. No release may start merely on the
  assumption that the predecessor change solves serving.
* **Migration entrypoint** (`scripts/deploy-migrate.sh:66`): admit the new
  predecessor only after verifying the signed run-specific evidence, live
  rechecks and exact bytes; pass the evidence and authorization to the writer.
  Keep the existing Training witness checks, canonical-main recheck, release
  lock, identity, drain, backup and pending-set checks. This closes the gap
  between preflight and the writer rather than trusting a stale capture.

The implementation must also update the manifest, preflight/authorization
schemas, signing and verification bundle, host-side snapshot and postflight,
and the runbooks together; no individual gate is sufficient. The current online
gate is limited to the exact InBody expansion, so these migrations cannot use
it without a separate explicit owner order and reviewed gate change. This design
does not decide that availability can be sacrificed: a release plan must show a
safe zero-downtime path or demonstrate why it is impossible or unsafe before
proposing maintenance.

## Test plan for a future implementation

* Pure/unit: canonical serialization and digest stability; exact complete
  history, both SQL checksums and signatures; successful ancestry and run
  bindings. Reject missing/extra/duplicate history, checksum mismatch,
  unfinished or rolled-back rows, unexpected pending migration or SQL change,
  missing/changed schema objects and constraints, absent or changed route/app,
  wrong DB identity, changed delete count, absent commit objects/non-ancestor,
  malformed/unknown/oversized record, bad encoding, tampered bytes, bad or
  untrusted signature/key/purpose, expired/future evidence and mismatched
  run/attempt/nonce/artifact/authorization. Include existing Training/Auth,
  glossary and same-SHA regression cases.
* Writer: valid transition succeeds once; reject absent, malformed, symlinked,
  appeared or changed marker, wrong bytes/digest/state/manifest, unrelated
  release or authorization, expired or replayed evidence, competing lock,
  duplicate run and marker mutation between initial read and rename. Inject
  failures around write, fsync, rename and spawn acknowledgement; prove no
  silent retry or loss of recovery evidence and preserve existing transitions.
* Integration: use synthetic data in loopback `bodycast_test` only, with the
  established test database guard and deterministic cleanup. Build the exact
  two-pending history, synthetic glossary marker, app/route identities and signed
  test evidence; exercise preflight, isolated backup/restore rehearsal, final
  recheck, writer transition, migration, postflight and simulated serving gate.
  Independently inject changed marker, history, schema, delete count, pending
  SQL, DB identity, topology, ancestry, expired/signature/run mismatch, concurrent
  writer/second run and interruption before and after `ddl-started`; assert
  failure occurs at the correct boundary, no unauthorized DDL or route switch,
  and recovery evidence remains. Test no production endpoint or credentials.

## Rollout and rollback

1. Owner resolves the decisions below and reviews a complete implementation and
   zero-downtime release plan, including the serving contract and delete impact.
   Merge that implementation only after review; this document starts no release.
2. Require both exact-current-main CI workflows and focused tests, including the
   isolated database case and required rehearsal evidence. Failure blocks the
   release; CI and merge alone authorize no production operation.
3. Only on a separate owner order, run fresh preflight and verify exact main,
   live topology, history, schema, backup and restore/rehearsal. A failed gate
   issues no usable signed predecessor and stops before DDL. Obtain separate
   exact-SHA and pending-digest DDL authorization and any delete confirmation.
4. The migration workflow signs fresh evidence and rechecks under lock; failure
   before `ddl-started` blocks DDL and requires fresh evidence for a new attempt.
   At or after `ddl-started`, assume partial DDL, preserve the marker and backup,
   do not retry or manually edit either, and use only owner-authorized cutback
   after its compatibility checks. If maintenance was entered, follow the
   runbook's recovery procedure; restore serving first only when the old app and
   schema are proven compatible, never blindly reattach it after possible DDL.
5. Postflight and the separately authorized serving gate verify the exact
   candidate, schema, route, readiness, auth and worker handoff. A failed gate
   does not publish an unverified route; after any route ambiguity preserve
   evidence and follow the existing route/worker recovery rules. A healthy prior
   serving slot remains the rollback target only when its compatibility is
   established. Do not repair a marker or backup manually.

## Owner decisions

1. **Signing key owner and storage:** recommend the existing owner-controlled
   production migration Ed25519 key in the protected `production` environment,
   with separate purpose/domain and reviewed rotation/revocation. Confirm whether
   a dedicated key and separate custodian are required.
2. **Freshness:** recommend at most one hour from both snapshot and issue, as in
   the existing signer, with immediate locked rechecks; shorten if operationally
   practical. Confirm the maximum and clock-skew policy.
3. **Descendant SHA:** recommend retaining verified ancestry from both live app
   and marker origin to exact current main. Separately decide whether serving
   must use a strict descendant of the migration SHA; recommend retaining the
   existing Training restriction until an explicitly reviewed same-SHA contract
   proves safe, while avoiding an unreviewed exception for this path.
4. **Portion delete:** recommend a separate explicit owner confirmation bound to
   the SQL checksum, pending digest and fresh affected-row count, in addition to
   DDL authorization. Confirm the requirement before any release.
