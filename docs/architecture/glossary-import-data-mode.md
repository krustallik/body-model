# Glossary import: data-import mode for production migrations

Status: design approved by the owner (2026-12-16). This document is step 1: it fixes the contract. The `execute` path is not changed yet.

## Scope

Load the reviewed Ukrainian food glossary into `food_word_translation` and rebuild `food_word_translation_ua_vocab` on production. The data is not in Git. The loader is `scripts/nutrition/load-food-word-translation.ts`, and its import is idempotent: it replaces both tables in one transaction.

This is a data operation, not a schema migration. The schema already exists on production (migrations below). No DDL runs in this mode.

## Schema it depends on

| Migration | Tables |
| --- | --- |
| `20261215190000_food_word_translation` | `food_word_translation` |
| `20261215190100_food_word_translation_ua_index` | index on `food_word_translation.ua` |
| `20261215190200_food_word_translation_ua_vocab_index` | `food_word_translation_ua_vocab` and its index |

These migrations are applied and immutable. The import requires all three to be recorded as applied before it runs.

## Contract (what the signed envelope binds)

1. **Manifest kind `data-import`**, id `glossary-import-v1`. It has no migrations. `requiredAppliedMigrations` lists the three migrations above. `requiredTablesBefore` lists `food_word_translation` and `food_word_translation_ua_vocab`.
2. **Input digest.** The sha256 of the glossary archive the runner receives. Preflight and execute must see the same digest.
3. **Expected counts** from the loader's dry run on that archive: rows, stored rows, stored `ok` rows, vocabulary size, and downgraded rows. The current reference values are `313671` rows, `305510` stored, `89109` `ok`, `16490` vocabulary words, `719` downgraded `ok` rows (the Russian-letter rows that now load as `skip`). These are reference values from the 2026-12-16 dry run and must be recomputed for any new archive.
4. **Confirmation string** `MIGRATE_PRODUCTION:<release sha>:<digest>`, where the digest is over the manifest, the input digest, and the expected counts. The format matches the existing schema confirmation.

## Gates

- **Preflight (no DDL).** Confirms the three migrations are applied, both tables exist, and their state is either empty or equal to the expected pre-import state. Takes the same backup as today. Whether maintenance mode is allowed is not decided; the proposal is to refuse it until the owner confirms.
- **Authorization.** The owner's confirmation binds the release SHA, the manifest, the input digest, and the expected counts. Nothing else is accepted.
- **Execute.** Does not run `prisma migrate deploy`. Streams the archive to the private remote temporary context, verifies its digest on the server, and runs `load-food-word-translation.ts --apply` inside the exact-SHA migrator image.
- **Postflight.** Row counts of both tables and the sha256 of the loaded row set must equal the expected values. Any mismatch fails the run; the backup stays available.

## Open decisions (before step 2)

- **Where the archive lives.** Proposed: a private GitHub Release `glossary-ua-v1` with the archive and its sha256. Creating it is an outward publication and needs the owner's explicit OK.
- **Release SHA.** The import runs on a SHA whose loader contains the Russian-letter fix (PR #187). It must not run from a SHA that lacks it.

## Not in this step

- No change to `production-migrate.yml`, `production-migration-manifests.mjs`, the preflight, sign, or final-guard scripts.
- No new workflow. The workflow count stays at 11.
- No production access.

## Related

- Loader and gate: `src/modules/food-catalog/food-word-translation.ts`, `scripts/nutrition/load-food-word-translation.ts`.
- Existing pipeline: `.github/workflows/production-migrate.yml` and `scripts/production-migration-*.mjs`.
