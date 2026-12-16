# Glossary import: production data load (glossary-import-v1)

Status: implemented on branch `fix/glossary-ukrainian-letters`. Production execution is not yet run; it needs the owner's order through the workflow.

## Scope

Load the reviewed Ukrainian food glossary into `food_word_translation` and `food_word_translation_ua_vocab` on production, so that Ukrainian food searches resolve through the glossary. The data itself is not in Git.

## What is pending on production

The three migrations below add the glossary tables and their indexes. They were applied on production on 2026-12-15 (21:32 UTC, `_prisma_migrations` finished, no rollback). The glossary tables exist and are empty, so this import adds no migration and no DDL. The preflight confirms this state before anything runs.

| Migration | Objects |
| --- | --- |
| `20261215190000_food_word_translation` | `food_word_translation`, `food_word_translation_ua_vocab` |
| `20261215190100_food_word_translation_ua_index` | `food_word_translation_ua_idx` |
| `20261215190200_food_word_translation_ua_vocab_index` | `food_word_translation_ua_vocab_gist_idx` |

## Manifest contract

`glossary-import-v1` (`scripts/production-migration-manifests.mjs`) is a dynamic maintenance manifest:

- `exactPendingMigrations` is empty. Any pending migration blocks the import (`evaluateProductionPreflight`).
- `requiredAppliedMigrationNames` is exactly the three migrations above. The preflight blocks the import if any of them is not in the completed history.
- The glossary objects must be present before and after (`postflightObjects`). They are created by the applied migrations, so nothing forbids them beforehand.
- The schema before the import is the `training-session-context-v1` postflight state, with names translated through `scripts/production-migration-manifests.mjs`. That translation covers the renames and drops made by the auth_multiuser migration (timestamp 20261027120000), and the 63-byte PostgreSQL identifier limit. Signatures from the pre-auth baseline are not required for this manifest, because they no longer describe the migrated objects.
- Two post-auth constraint names (`StrengthDiarySession_id_currentSnapshotRevision_fkey`, `StrengthSessionAccountingOperation_sessionId_resultSnapsho_fkey`) are not in the reviewed inventory that the production previous-app capture reads. The glossary inventory matches that capture list exactly, so the two schema digests agree. These two are left out of the Stage 02 presence check; auth_multiuser renames both constraints, and the applied history attests it.

The owner confirmation, the signed authorization, the writer drain, the backup and restore check, and the final guard are the existing maintenance gates. They are unchanged.

## Execute

After `prisma migrate deploy` and the after-DDL guard, `scripts/deploy-migrate.sh` runs the glossary import when the manifest is `glossary-import-v1`:

1. Decompresses `glossary-import-v1.sql.gz` from the private signed context and checks the SHA-256 of the SQL against the pinned value.
2. Runs the SQL in one transaction (`psql -1 -v ON_ERROR_STOP=1`) inside `bodycast-db-prod`.
3. The SQL deletes both tables, inserts the reviewed rows, and then asserts the reviewed counts in a `DO` block. A count mismatch raises an exception and rolls back the whole import.
4. Only after that does it write the `schema-applied` marker.

The workflow (`.github/workflows/production-migrate.yml`, `execute` job) fetches the gzip from the release `glossary-import-v1`, checks it against the pinned gzip SHA-256 on the runner, and streams it with the signed context. It is only added for this manifest.

## Pinned values

| Item | Value |
| --- | --- |
| SQL sha256 | `98e17e6ce0266c60d4f83a9ab039e4ae5348e17a7e3c52b9da17942bdc119e70` |
| gzip sha256 | `18b5a7e8fb367223b2c92fa0514286ef3dd6cfdfe73bf01413d92f2c2c137f05` |
| Rows | 305510 stored from 313671 reviewed rows |
| `ok` rows | 89109 |
| Vocabulary | 16490 words |
| Downgraded `ok` rows | 719 (Russian-only letters; they load as `skip`) |

The SQL is produced by `scripts/nutrition/build-glossary-import-sql.ts` from the reviewed batches. The counts come from the dry run of `scripts/nutrition/load-food-word-translation.ts` on the same batches.

## Maintenance window

The `maintenance` mode drains the writers while the migrations and the import run. The app then stays in maintenance until an exact-SHA deploy of the same release. The UI change (PR #188) ships in that deploy.

## Open decision

The archive must be reachable from the workflow. This repository is public, so a GitHub Release is public too. The original plan assumed a private release, which is not possible here. The owner must choose where the gzip is published before the execute step can run.

## Recovery

The import is one transaction, so a failure leaves the tables as they were before it. The marker stays at `ddl-started`, and the operator must resolve it before a rerun.
