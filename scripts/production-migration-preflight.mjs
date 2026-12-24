import { readFile, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { V7_VALUE_AWARE_DAILY_SOURCE_MIGRATION, V7_VALUE_AWARE_DAILY_SOURCE_TRIGGER_SIGNATURES, STAGE_02_MANIFEST, ACTIVE_ENERGY_UNIFIED_MANIFEST, AUTH_MULTIUSER_MANIFEST, V4_REPUBLICATION_MANIFEST, TRAINING_MUTATION_LEDGER_MANIFEST, TRAINING_SESSION_CONTEXT_MANIFEST, PRODUCTION_MIGRATION_MANIFESTS, TRAINING_SESSION_CONTEXT_APPLIED_OUTPUT_MIGRATIONS, TRAINING_SESSION_CONTEXT_PENDING_OUTPUT_OBJECTS, TRAINING_SESSION_CONTEXT_PENDING_OUTPUT_SIGNATURES, getProductionMigrationManifest, currentSchemaObjectNames } from "./production-migration-manifests.mjs";
import { verifyManifestBlob, verifyExecutionFileMatchesBlob, readCommittedMigrationTree, readCommittedGitBlob, sha256 } from "./production-migration-integrity.mjs";
import { canonicalSha256, verifyAuthorizationEnvelope, INBODY_ONLINE_EXPANSION_MIGRATIONS, INBODY_ONLINE_EXPANSION_LAST_MIGRATION, isAppliedBeyondInBodyOnlineSet } from "./production-migration-authorization.mjs";
import { evaluateProductionPreMaintenanceReadiness, evaluateProductionWriterDrain } from "./production-writer-drain.mjs";
import { isCanonicalPostgresDatabaseIdentity, isHistoricalPostgresDatabaseIdentity, samePostgresDatabaseIdentity } from "./postgres-database-identity.mjs";
import { successfulMigrationHistory } from "./production-empty-install-ledger.mjs";

export const EXPECTED_PENDING_MIGRATIONS = ACTIVE_ENERGY_UNIFIED_MANIFEST.migrations.map(({ name }) => name);
export const EXPECTED_V4_REPUBLICATION_PENDING_MIGRATIONS = V4_REPUBLICATION_MANIFEST.migrations.map(({ name }) => name);
export const EXPECTED_MIGRATION_OBJECTS = Object.freeze([
  "ExerciseCatalog.currentLoadAccountingConfigId", "ExerciseLoadConfiguration", "ExerciseCatalog_currentLoadAccountingConfigId_key",
  "ExerciseLoadConfiguration_exerciseCatalogId_configVersion_key", "ExerciseLoadConfiguration_exerciseCatalogId_createdAt_idx",
  "ExerciseLoadConfiguration_pkey", "ExerciseLoadConfiguration_exerciseCatalogId_fkey", "ExerciseCatalog_currentLoadAccountingConfigId_fkey",
  "ProgramExercise.loadAccountingConfigSnapshot", "StrengthSessionExercise.loadAccountingConfigSnapshot", "StrengthSet.loadAccountingOverride",
  "HealthMetricSample.source", "StrengthAccountingOperationStatus", "StrengthDiarySession.accountingInputRevision",
  "StrengthDiarySession.effectiveAccountingAt", "StrengthDiarySession.accountingTimeZone", "StrengthDiarySession.accountingTimeZoneProvenance",
  "StrengthDiarySession.currentSnapshotRevision", "StrengthDiarySession_accountingInputRevision_positive", "StrengthSessionAccountingSnapshot",
  "StrengthSessionAccountingSnapshot_session_input_revision_idx", "StrengthSessionAccountingSnapshot_session_fingerprint_idx",
  "StrengthSessionAccountingSnapshot_pkey", "StrengthSessionAccountingSnapshot_sessionId_fkey", "StrengthSessionAccountingSnapshot_session_revision_key",
  "StrengthSessionAccountingSnapshot_positive_revisions", "StrengthSessionAccountingSnapshot_fingerprint_hex", "StrengthSessionAccountingOperation",
  "StrengthSessionAccountingOperation_session_status_created_idx", "StrengthSessionAccountingOperation_pkey",
  "StrengthSessionAccountingOperation_sessionId_fkey", "StrengthSessionAccountingOperation_session_key_key",
  "StrengthSessionAccountingOperation_digest_hex", "StrengthSessionAccountingOperation_completed_has_result",
  "StrengthDiarySession_current_snapshot_fkey", "StrengthSessionAccountingOperation_result_snapshot_fkey",
]);
// The same objects under the names auth_multiuser gave them. Only manifests that run on the post-auth schema use these
// (manifest.postAuthSchemaNames); the earlier manifests keep the pre-auth names their schema had when they ran.
const EXPECTED_MIGRATION_OBJECTS_POST_AUTH = Object.freeze(currentSchemaObjectNames(EXPECTED_MIGRATION_OBJECTS));
// Two post-auth names are not in the reviewed inventory that the production capture also reads, so a post-auth manifest
// cannot check them through the inventory. auth_multiuser renames both constraints (RENAME CONSTRAINT), and the applied
// migration history attests that rename, so these two are left out of the object-presence check for post-auth manifests.
export const POST_AUTH_STAGE02_NAMES_OUTSIDE_INVENTORY = Object.freeze([
  "StrengthDiarySession_id_currentSnapshotRevision_fkey",
  "StrengthSessionAccountingOperation_sessionId_resultSnapsho_fkey",
]);
function stage02ObjectNamesFor(manifest) {
  if (manifest.postAuthSchemaNames !== true) return EXPECTED_MIGRATION_OBJECTS;
  const outside = new Set(POST_AUTH_STAGE02_NAMES_OUTSIDE_INVENTORY);
  return EXPECTED_MIGRATION_OBJECTS_POST_AUTH.filter((name) => !outside.has(name));
}

export const ALL_REVIEWED_MIGRATIONS = [...new Map([
  ...STAGE_02_MANIFEST.migrations,
  ...Object.values(PRODUCTION_MIGRATION_MANIFESTS).filter((manifest) => manifest.ciOnly !== true).flatMap((manifest) => [
    ...manifest.migrations,
    ...(manifest.requiredAppliedMigrations ?? []),
  ]),
].map((migration) => [migration.name, migration])).values()];
export function getProductionSchemaInventoryObjectNames(manifestId = ACTIVE_ENERGY_UNIFIED_MANIFEST.id) {
  const manifest = getProductionMigrationManifest(manifestId);
  return [...new Set([
    ...ALL_REVIEWED_OBJECTS,
    ...manifest.requiredObjectsBefore,
    ...manifest.postflightObjects,
    ...(manifest.partialObjects ?? []),
  ])].sort();
}
export const ALL_REVIEWED_OBJECTS = [...new Set([
  ...EXPECTED_MIGRATION_OBJECTS,
  ...Object.values(PRODUCTION_MIGRATION_MANIFESTS).filter((manifest) => manifest.ciOnly !== true).flatMap((manifest) => [
    ...manifest.requiredObjectsBefore,
    ...manifest.postflightObjects,
    ...(manifest.partialObjects ?? []),
  ]),
])];

export function assertPreMaintenanceStorageHeadroom(value) {
  const fields = ["contract", "databaseBytes", "databaseFilesystemFreeBytes", "dockerFilesystemFreeBytes",
    "priorAppImageBytes", "runnerTemporaryFilesystemFreeBytes", "runnerDockerFilesystemFreeBytes", "sharedFilesystem",
    "runnerTemporaryAndDockerSharedFilesystem", "requiredDatabaseFreeBytes", "requiredDockerFreeBytes",
    "requiredRunnerFreeBytes", "requiredRunnerDockerFreeBytes"].sort();
  if (!value || typeof value !== "object" || Array.isArray(value)
    || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(fields)
    || value.contract !== "bodycast-auth-migration-pre-maintenance-headroom-v1"
    || typeof value.sharedFilesystem !== "boolean"
    || typeof value.runnerTemporaryAndDockerSharedFilesystem !== "boolean"
    || [value.databaseBytes, value.databaseFilesystemFreeBytes, value.dockerFilesystemFreeBytes, value.priorAppImageBytes,
      value.runnerTemporaryFilesystemFreeBytes, value.runnerDockerFilesystemFreeBytes, value.requiredDatabaseFreeBytes,
      value.requiredDockerFreeBytes, value.requiredRunnerFreeBytes, value.requiredRunnerDockerFreeBytes]
      .some((item) => !Number.isSafeInteger(item) || item < 1)) {
    throw new Error("Pre-maintenance storage/headroom evidence is missing or malformed.");
  }
  const expectedDatabaseFree = value.sharedFilesystem ? value.databaseBytes + 2 * value.priorAppImageBytes : value.databaseBytes;
  const expectedDockerFree = value.sharedFilesystem ? expectedDatabaseFree : 2 * value.priorAppImageBytes;
  const expectedRunnerTempFree = value.runnerTemporaryAndDockerSharedFilesystem ? 3 * value.databaseBytes : value.databaseBytes;
  const expectedRunnerDockerFree = value.runnerTemporaryAndDockerSharedFilesystem ? 3 * value.databaseBytes : 2 * value.databaseBytes;
  if (![expectedDatabaseFree, expectedDockerFree, expectedRunnerTempFree, expectedRunnerDockerFree].every(Number.isSafeInteger)
    || value.requiredDatabaseFreeBytes !== expectedDatabaseFree
    || value.requiredDockerFreeBytes !== expectedDockerFree
    || value.requiredRunnerFreeBytes !== expectedRunnerTempFree
    || value.requiredRunnerDockerFreeBytes !== expectedRunnerDockerFree
    || value.databaseFilesystemFreeBytes < expectedDatabaseFree
    || value.dockerFilesystemFreeBytes < expectedDockerFree
    || value.runnerTemporaryFilesystemFreeBytes < expectedRunnerTempFree
    || value.runnerDockerFilesystemFreeBytes < expectedRunnerDockerFree) {
    throw new Error("Pre-maintenance database, Docker, or backup/restore filesystem headroom is below the conservative release requirement.");
  }
  return true;
}

function sorted(values) { return [...values].sort(); }
function sameArray(left, right) { return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right)); }

export function evaluateProductionMigrationTree(migrationDirectories, manifestId = ACTIVE_ENERGY_UNIFIED_MANIFEST.id) {
  const manifest = getProductionMigrationManifest(manifestId);
  const actualDirectories = sorted(migrationDirectories);
  const blockers = [];
  if (!sameArray(migrationDirectories, [...new Set(migrationDirectories)])) {
    blockers.push("Release tree contains duplicate migration directory names.");
  }
  if (actualDirectories.some((name) => !/^\d{14}_[A-Za-z0-9_]+$/.test(name))) {
    blockers.push("Release tree contains a malformed Prisma migration directory name.");
  }
  if (manifest.dynamicMigrationSet === true) {
    return {
      manifestId: manifest.id,
      expectedDirectories: actualDirectories,
      actualDirectories,
      ready: blockers.length === 0 && actualDirectories.length > 0,
      blockers: actualDirectories.length ? blockers : [...blockers, "Release tree contains no Prisma migrations."],
    };
  }
  const expectedDirectories = [
    ...(manifest.requiredAppliedMigrations ?? []).map(({ name }) => name),
    ...manifest.migrations.map(({ name }) => name),
  ];
  if (manifest.requireCompleteReleaseTree === true
    && (!sameArray(expectedDirectories, [...new Set(expectedDirectories)])
      || !sameArray(expectedDirectories, migrationDirectories))) {
    blockers.push("Reviewed predecessor and pending sets do not cover the complete release migration tree exactly.");
  }
  return {
    manifestId: manifest.id,
    expectedDirectories: sorted(expectedDirectories),
    actualDirectories,
    ready: blockers.length === 0,
    blockers,
  };
}

function isValidPreparedTransactionTimestamp(value) {
  const match = typeof value === "string"
    ? value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/)
    : null;
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (!daysInMonth || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) return false;
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 15 || Number(zone.slice(4, 6)) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

const SAFE_BLOCKER_CATEGORIES = Object.freeze([
  ["data-fingerprint", /fingerprint|public-table rows|sequence state/i],
  ["schema-inventory", /schema|object signature|baseline table/i],
  ["database-identity", /database|postgresql|endpoint|role identity/i],
  ["writer-drain", /writer|client backend/i],
  ["database-locks", /lock|prepared transaction/i],
  ["migration-history", /migration|_prisma_migrations/i],
  ["release-integrity", /manifest|release tree|execution-integrity|git blob/i],
]);

export function safeBlockerCategories(blockers) {
  const categories = new Set();
  for (const blocker of Array.isArray(blockers) ? blockers : []) {
    if (typeof blocker !== "string") {
      categories.add("unclassified");
      continue;
    }
    const category = SAFE_BLOCKER_CATEGORIES.find(([, pattern]) => pattern.test(blocker))?.[0] ?? "unclassified";
    categories.add(category);
  }
  return [...categories].sort();
}

const MIGRATION_HISTORY_DIAGNOSTIC_PATTERNS = Object.freeze([
  ["invalid-migration-history-row", /^(Production migration history contains an invalid row\.)$/],
  ["release-checksum-inventory-unavailable", /^(Exact current-release migration file checksums are unavailable or incomplete\.)$/],
  ["release-migration-tree-duplicate-directories", /^(Release tree contains duplicate migration directory names\.)$/],
  ["release-migration-tree-malformed-directory", /^(Release tree contains a malformed Prisma migration directory name\.)$/],
  ["release-migration-tree-empty", /^(Release tree contains no Prisma migrations\.)$/],
  ["release-migration-tree-manifest-mismatch", /^(Reviewed predecessor and pending sets do not cover the complete release migration tree exactly\.)$/],
  ["inbody-migration-requires-online-mode", /^(The exact InBody reportData migration requires online expansion mode; maintenance mode is prohibited for this pending set\.)$/],
  ["unexpected-migration", /^Database contains migration rows absent from this release tree: (.+)\.$/],
  ["incomplete-migration", /^Incomplete\/failed migration rows exist: (.+)\.$/],
  ["rolled-back-migration", /^Rolled-back migration rows require manual review: (.+)\.$/],
  ["duplicate-migration-history", /^Duplicate migration history rows require manual review: (.+)\.$/],
  ["malformed-migration-row", /^Production migration history row ([^ ]+) has an unknown or malformed execution state\.$/],
  ["stage02-checksum-mismatch", /^Stage 02 migration ([^ ]+) checksum differs from the reviewed Git blob\.$/],
  ["stage02-not-successful", /^Required Stage 02 migration ([^ ]+) is not recorded as successful with valid recovery history\.$/],
  ["release-checksum-mismatch", /^Applied migration ([^ ]+) checksum differs from its exact release file\.$/],
  ["partial-manifest-history", /^Pending manifest migration\(s\) already have incomplete or unknown history rows: (.+)\.$/],
  ["required-prior-checksum-mismatch", /^Required prior migration ([^ ]+) checksum differs from the reviewed Git blob\.$/],
  ["required-prior-not-successful", /^Required prior migration ([^ ]+) is not recorded as successful with valid recovery history\.$/],
]);

/**
 * Expose stable migration-history codes and strictly formatted Prisma migration
 * names. Except for unexpected history rows, names must belong to the exact
 * release tree. Never pass arbitrary production text into workflow logs.
 */
export function safeMigrationHistoryDiagnostics(blockers, allowedMigrationNames) {
  const allowed = new Set(Array.isArray(allowedMigrationNames)
    ? allowedMigrationNames.filter((name) => typeof name === "string" && /^\d{14}_[A-Za-z0-9_]+$/.test(name))
    : []);
  const diagnostics = [];
  for (const [blockerIndex, blocker] of (Array.isArray(blockers) ? blockers : []).entries()) {
    if (typeof blocker !== "string") continue;
    for (const [code, pattern] of MIGRATION_HISTORY_DIAGNOSTIC_PATTERNS) {
      const match = pattern.exec(blocker);
      if (!match) continue;
      if (code === "invalid-migration-history-row" || code === "release-checksum-inventory-unavailable"
        || code.startsWith("release-migration-tree-") || code === "inbody-migration-requires-online-mode") {
        diagnostics.push({ blockerIndex, code, migrationCount: 0, migrations: [] });
        break;
      }
      const candidates = match[1].split(",").map((name) => name.trim()).filter(Boolean);
      const migrations = code === "unexpected-migration" ? [] : candidates.filter((name) =>
        /^\d{14}_[A-Za-z0-9_]+$/.test(name) && allowed.has(name));
      diagnostics.push({ blockerIndex, code, migrationCount: candidates.length, migrations });
      break;
    }
  }
  return diagnostics;
}

const SCHEMA_MIGRATION_DIAGNOSTIC_PATTERNS = Object.freeze([
  ["schema-inventory-name-set-mismatch", /^(Schema inventory names do not exactly match the closed production migration manifests\.)$/],
  ["migration-output-present", /^Migration output objects already exist while the exact migration set is pending: (.+)\.$/],
  ["prior-migration-output-present", /^Prior migration output objects should be absent before this migration set: (.+)\.$/],
  ["pre-migration-schema-already-changed", /^Required pre-migration schema objects already contain target migration changes: (.+)\.$/],
  ["pre-migration-schema-object-missing", /^Required pre-migration schema objects are missing: (.+)\.$/],
  ["pre-migration-schema-signature-mismatch", /^Required pre-migration schema signatures differ from the reviewed baseline: (.+)\.$/],
  ["pre-migration-exact-schema-signature-mismatch", /^Required exact pre-migration schema signatures differ from the reviewed baseline: (.+)\.$/],
]);

/** Expose reviewed schema-object names only; never log arbitrary DB text. */
export function safeSchemaMigrationDiagnostics(blockers, allowedSchemaObjectNames) {
  const allowed = new Set(Array.isArray(allowedSchemaObjectNames) ? allowedSchemaObjectNames : []);
  const diagnostics = [];
  for (const [blockerIndex, blocker] of (Array.isArray(blockers) ? blockers : []).entries()) {
    if (typeof blocker !== "string") continue;
    for (const [code, pattern] of SCHEMA_MIGRATION_DIAGNOSTIC_PATTERNS) {
      const match = pattern.exec(blocker);
      if (!match) continue;
      if (code === "schema-inventory-name-set-mismatch") {
        diagnostics.push({ blockerIndex, code, objectCount: 0, objects: [] });
        break;
      }
      const candidates = match[1].split(",").map((name) => name.trim()).filter(Boolean);
      diagnostics.push({
        blockerIndex,
        code,
        objectCount: candidates.length,
        objects: candidates.filter((name) => allowed.has(name)),
      });
      break;
    }
  }
  return diagnostics;
}

/** Expose pending names from the exact reviewed release tree, never DB-only names. */
export function safePendingMigrationDiagnostics(pendingMigrationNames, allowedMigrationNames) {
  const allowed = new Set(Array.isArray(allowedMigrationNames)
    ? allowedMigrationNames.filter((name) => typeof name === "string" && /^\d{14}_[A-Za-z0-9_]+$/.test(name))
    : []);
  const pending = Array.isArray(pendingMigrationNames) ? pendingMigrationNames : [];
  return {
    migrationCount: pending.length,
    migrations: pending.filter((name) => typeof name === "string"
      && /^\d{14}_[A-Za-z0-9_]+$/.test(name) && allowed.has(name)),
  };
}

/** Return only positions of unmatched migration-category blockers, never their text. */
export function safeUnclassifiedMigrationHistoryBlockerIndexes(blockers, ...diagnosticGroups) {
  const rows = Array.isArray(blockers) ? blockers : [];
  const explained = new Set(diagnosticGroups.flatMap((group) => Array.isArray(group)
    ? group.map((item) => item?.blockerIndex).filter((index) => Number.isSafeInteger(index))
    : []));
  return rows.flatMap((blocker, index) => safeBlockerCategories([blocker]).includes("migration-history")
    && !explained.has(index) ? [index] : []);
}

function safePreMaintenanceCheckIds(report, now) {
  const failed = new Set();
  if (report?.identity?.database !== "bodycast") failed.add("database-name");
  if (report?.identity?.role !== "bodycast") failed.add("database-role");
  if (!String(report?.identity?.serverVersion ?? "").startsWith("17.")) failed.add("postgres-major-version");
  if (!isCanonicalPostgresDatabaseIdentity(report?.identity)) failed.add("database-endpoint-identity");
  if (!/^[a-f0-9]{64}$/.test(String(report?.logicalDataFingerprint ?? ""))) failed.add("logical-data-fingerprint");
  const readiness = evaluateProductionPreMaintenanceReadiness(report, { now });
  for (const check of readiness.checks) {
    if (check?.passed === false && typeof check.id === "string" && /^[a-z0-9-]+$/.test(check.id)) failed.add(check.id);
  }
  return [...failed].sort();
}

function canonicalHistory(migrations) {
  if (!Array.isArray(migrations)) return null;
  return migrations.map((entry) => ({
    name: entry.name,
    checksum: entry.checksum ?? null,
    startedAt: entry.startedAt ?? null,
    finishedAt: entry.finishedAt ?? null,
    rolledBackAt: entry.rolledBackAt ?? null,
    logsSha256: entry.logsSha256 ?? entry.logsFingerprint ?? null,
  })).sort((a, b) => a.name.localeCompare(b.name) || String(a.startedAt).localeCompare(String(b.startedAt)));
}

export function migrationHistoryDifferenceSummary(sourceMigrations, restoredMigrations) {
  const source = canonicalHistory(sourceMigrations);
  const restored = canonicalHistory(restoredMigrations);
  if (!source || !restored) return null;
  const fields = ["name", "checksum", "startedAt", "finishedAt", "rolledBackAt", "logsSha256"];
  const differences = [];
  for (let index = 0; index < Math.max(source.length, restored.length); index += 1) {
    const left = source[index];
    const right = restored[index];
    const changedFields = fields.filter((field) => (left?.[field] ?? null) !== (right?.[field] ?? null));
    if (!changedFields.length) continue;
    const candidateName = left?.name ?? right?.name ?? null;
    differences.push({
      index,
      name: typeof candidateName === "string" && /^\d{14}_[A-Za-z0-9_]+$/.test(candidateName) ? candidateName : null,
      changedFields,
    });
  }
  return { sourceCount: source.length, restoredCount: restored.length, differences };
}

const LIFECYCLE_REVISION_CONSTRAINT = "PhysiologyV7Lifecycle_unifiedTargetRevision_supported";
const LIFECYCLE_REVISION_VALUES = [
  "unified-experimental-physiology-state-v3-relative-muscle-daily-cumulative-diagnostics",
  "unified-experimental-physiology-state-v4-physical-glycogen-water-2p7-exact-once",
];
const LIFECYCLE_REVISION_SIGNATURE_PREFIX = 'c|validated=true|table="PhysiologyV7Lifecycle"|definition=CHECK ("unifiedTargetRevision"::text = ANY (';
const LIFECYCLE_REVISION_SOURCE_SIGNATURE = `${LIFECYCLE_REVISION_SIGNATURE_PREFIX}ARRAY[${LIFECYCLE_REVISION_VALUES.map((value) => `'${value}'::character varying`).join(", ")}]::text[]))`;
const LIFECYCLE_REVISION_RESTORED_SIGNATURE = `${LIFECYCLE_REVISION_SIGNATURE_PREFIX}ARRAY[${LIFECYCLE_REVISION_VALUES.map((value) => `'${value}'::character varying::text`).join(", ")}]))`;
const PUBLICATION_SOURCE_VALUES = ["health", "day", "training", "stepper"];
const PUBLICATION_SOURCE_SIGNATURE_PREFIX = 'c|validated=true|table="UnifiedPublicationBlock"|definition=CHECK (source::text = ANY (';
const PUBLICATION_SOURCE_CHECK_SIGNATURE = `${PUBLICATION_SOURCE_SIGNATURE_PREFIX}ARRAY[${PUBLICATION_SOURCE_VALUES.map((value) => `'${value}'::character varying`).join(", ")}]::text[]))`;
const PUBLICATION_SOURCE_CHECK_RESTORED_SIGNATURE = `${PUBLICATION_SOURCE_SIGNATURE_PREFIX}ARRAY[${PUBLICATION_SOURCE_VALUES.map((value) => `'${value}'::character varying::text`).join(", ")}]))`;

const TRAINING_PG17_RESTORED_CONSTRAINT_SIGNATURES = Object.freeze({
  UnifiedPublicationBlock_source_check: Object.freeze([
    `c|validated=true|table="UnifiedPublicationBlock"|definition=CHECK (source::text = ANY (ARRAY['health'::character varying, 'day'::character varying, 'training'::character varying, 'stepper'::character varying, 'active_energy'::character varying]::text[]))`,
    `c|validated=true|table="UnifiedPublicationBlock"|definition=CHECK (source::text = ANY (ARRAY['health'::character varying::text, 'day'::character varying::text, 'training'::character varying::text, 'stepper'::character varying::text, 'active_energy'::character varying::text]))`,
  ]),
  StepperCreateOperation_payloadVersion_check: Object.freeze([
    `c|validated=true|table="StepperCreateOperation"|definition=CHECK ("payloadVersion" = 1)`,
  ]),
  StepperCreateOperation_state_check: Object.freeze([
    `c|validated=true|table="StepperCreateOperation"|definition=CHECK (state::text = ANY (ARRAY['PENDING'::character varying, 'COMMITTED'::character varying, 'TOMBSTONED'::character varying]::text[]))`,
    `c|validated=true|table="StepperCreateOperation"|definition=CHECK (state::text = ANY (ARRAY['PENDING'::character varying::text, 'COMMITTED'::character varying::text, 'TOMBSTONED'::character varying::text]))`,
  ]),
  StepperCreateOperation_result_check: Object.freeze([
    `c|validated=true|table="StepperCreateOperation"|definition=CHECK (state::text = 'PENDING'::text AND "workoutId" IS NULL OR (state::text = ANY (ARRAY['COMMITTED'::character varying, 'TOMBSTONED'::character varying]::text[])) AND "workoutId" IS NOT NULL)`,
    `c|validated=true|table="StepperCreateOperation"|definition=CHECK (state::text = 'PENDING'::text AND "workoutId" IS NULL OR (state::text = ANY (ARRAY['COMMITTED'::character varying::text, 'TOMBSTONED'::character varying::text])) AND "workoutId" IS NOT NULL)`,
  ]),
  TrainingSetCreateOperation_state_check: Object.freeze([
    `c|validated=true|table="TrainingSetCreateOperation"|definition=CHECK (state::text = ANY (ARRAY['PENDING'::character varying::text, 'COMMITTED'::character varying::text, 'TOMBSTONED'::character varying::text, 'REJECTED'::character varying::text]))`,
  ]),
  TrainingSetCreateOperation_result_check: Object.freeze([
    `c|validated=true|table="TrainingSetCreateOperation"|definition=CHECK ((state::text = ANY (ARRAY['PENDING'::character varying::text, 'REJECTED'::character varying::text])) AND "canonicalSetId" IS NULL OR (state::text = ANY (ARRAY['COMMITTED'::character varying::text, 'TOMBSTONED'::character varying::text])) AND "canonicalSetId" IS NOT NULL)`,
  ]),
  StrengthDiarySession_session_intent_check: Object.freeze([
    `c|validated=true|table="StrengthDiarySession"|definition=CHECK ("sessionIntent" IS NULL OR ("sessionIntent"::text = ANY (ARRAY['regular'::character varying::text, 'easy-deload'::character varying::text, 'strength'::character varying::text, 'test'::character varying::text, 'return-from-break'::character varying::text])))`,
  ]),
  StrengthDiarySession_session_load_assessment_check: Object.freeze([
    `c|validated=true|table="StrengthDiarySession"|definition=CHECK ("sessionLoadAssessment" IS NULL OR ("sessionLoadAssessment"::text = ANY (ARRAY['LIGHTER'::character varying::text, 'NOT_LIGHTER'::character varying::text])))`,
  ]),
  BodyCompositionReferenceMeasurement_uncertainty_basis_check: Object.freeze([
    `c|validated=true|table="BodyCompositionReferenceMeasurement"|definition=CHECK ("uncertaintyBasis"::text = ANY (ARRAY['device-reported'::character varying::text, 'published-study'::character varying::text, 'operator-estimate'::character varying::text, 'unquantified'::character varying::text]))`,
  ]),
});

function canonicalInventorySignature(object) {
  // PostgreSQL 17's dump/reparse moves the varchar[] -> text[] cast onto
  // individual literals in this reviewed CHECK. Admit only the complete exact
  // restored form, retaining the original digest used by existing captures.
  // Any other predicate, validation state, table, kind or object stays exact.
  if (object?.name === LIFECYCLE_REVISION_CONSTRAINT && object.present === true
    && object.kind === "constraint" && object.signature === LIFECYCLE_REVISION_RESTORED_SIGNATURE) {
    return LIFECYCLE_REVISION_SOURCE_SIGNATURE;
  }
  // The same PostgreSQL 17 pg_dump/reparse cast movement applies to this
  // reviewed V4 CHECK. Keep the accepted source and restored predicates exact.
  if (object?.name === "UnifiedPublicationBlock_source_check" && object.present === true
    && object.kind === "constraint" && object.signature === PUBLICATION_SOURCE_CHECK_RESTORED_SIGNATURE) {
    return PUBLICATION_SOURCE_CHECK_SIGNATURE;
  }
  // PostgreSQL 17.11's pg_get_constraintdef emits these exact forms for the
  // reviewed Training DDL. Canonicalize only the complete observed signature
  // for each named constraint; any changed predicate remains a mismatch.
  const trainingPg17Signatures = TRAINING_PG17_RESTORED_CONSTRAINT_SIGNATURES[object?.name];
  if (object?.present === true && object.kind === "constraint"
    && Array.isArray(trainingPg17Signatures) && trainingPg17Signatures.includes(object.signature)) {
    return TRAINING_MUTATION_LEDGER_MANIFEST.postflightSignatureEquals[object.name]
      ?? TRAINING_MUTATION_LEDGER_MANIFEST.postflightSignatureIncludes[object.name]
      ?? TRAINING_SESSION_CONTEXT_MANIFEST.postflightSignatureEquals[object.name]
      ?? TRAINING_SESSION_CONTEXT_MANIFEST.postflightSignatureIncludes[object.name]
      ?? object.signature;
  }
  return object?.signature ?? null;
}

export function schemaInventoryDigest(objects) {
  if (!Array.isArray(objects)) throw new Error("Schema inventory is unavailable.");
  const normalized = objects.map((object) => ({
    name: object?.name,
    present: object?.present === true,
    kind: object?.kind ?? null,
    signature: canonicalInventorySignature(object),
  })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return canonicalSha256(normalized);
}

export function schemaInventoryDifferenceSummary(sourceObjects, restoredObjects, {
  sourceServerVersion = null,
  restoredServerVersion = null,
} = {}) {
  if (!Array.isArray(sourceObjects) || !Array.isArray(restoredObjects)) return null;
  const sourceByName = new Map(sourceObjects.map((object) => [object?.name, object]));
  const restoredByName = new Map(restoredObjects.map((object) => [object?.name, object]));
  const changedObjects = [];

  for (const name of ALL_REVIEWED_OBJECTS) {
    const source = sourceByName.get(name);
    const restored = restoredByName.get(name);
    const changedFields = [];
    if (!source) changedFields.push("missing-from-source");
    if (!restored) changedFields.push("missing-from-restore");
    if (source && restored) {
      if (source.present !== restored.present) changedFields.push("present");
      if ((source.kind ?? null) !== (restored.kind ?? null)) changedFields.push("kind");
      if ((source.signature ?? null) !== (restored.signature ?? null)) changedFields.push("signature");
    }
    if (changedFields.length === 0) continue;

    const sourceHasSignature = typeof source?.signature === "string";
    const restoredHasSignature = typeof restored?.signature === "string";
    changedObjects.push({
      name,
      changedFields,
      ...(changedFields.includes("signature") ? {
        sourceSignatureSha256: sourceHasSignature ? canonicalSha256(source.signature) : null,
        restoredSignatureSha256: restoredHasSignature ? canonicalSha256(restored.signature) : null,
        normalizedSignaturesEqual: sourceHasSignature && restoredHasSignature
          ? normalizeObjectSignature(source.signature) === normalizeObjectSignature(restored.signature)
            || canonicalInventorySignature(source) === canonicalInventorySignature(restored)
          : false,
      } : {}),
    });
  }

  const sourceNames = sourceObjects.map((object) => object?.name).sort((a, b) => String(a).localeCompare(String(b)));
  const restoredNames = restoredObjects.map((object) => object?.name).sort((a, b) => String(a).localeCompare(String(b)));
  return {
    schemaVersion: 1,
    sourceServerVersion: typeof sourceServerVersion === "string" && /^\d+(?:\.\d+){1,2}$/.test(sourceServerVersion) ? sourceServerVersion : null,
    restoredServerVersion: typeof restoredServerVersion === "string" && /^\d+(?:\.\d+){1,2}$/.test(restoredServerVersion) ? restoredServerVersion : null,
    sourceInventorySha256: schemaInventoryDigest(sourceObjects),
    restoredInventorySha256: schemaInventoryDigest(restoredObjects),
    sourceObjectCount: sourceObjects.length,
    restoredObjectCount: restoredObjects.length,
    sourceNameSetSha256: canonicalSha256(sourceNames),
    restoredNameSetSha256: canonicalSha256(restoredNames),
    changedObjectCount: changedObjects.length,
    changedObjects,
  };
}

export function sanitizeConflictingLockDiagnostics(locks) {
  if (!Array.isArray(locks)) return null;
  const maxVisibleLocks = 50;
  const identifier = (value) => typeof value === "string" && /^[A-Za-z0-9_.$\"-]{1,128}$/.test(value) ? value : "unknown";
  const allowedBlockerTypes = new Set(["backend", "prepared-transaction"]);
  const sanitized = locks.slice(0, maxVisibleLocks).map((lock) => ({
    relation: identifier(lock?.relation),
    mode: identifier(lock?.mode),
    requiredLockMode: identifier(lock?.requiredLockMode),
    granted: typeof lock?.granted === "boolean" ? lock.granted : null,
    blockerType: allowedBlockerTypes.has(lock?.blockerType) ? lock.blockerType : "unknown",
    waitEventType: identifier(lock?.waitEventType),
    waitEvent: identifier(lock?.waitEvent),
    xactAgeSeconds: Number.isSafeInteger(lock?.xactAgeSeconds) && lock.xactAgeSeconds >= 0
      ? lock.xactAgeSeconds
      : null,
  })).sort((a, b) => `${a.relation}|${a.mode}|${a.blockerType}`.localeCompare(`${b.relation}|${b.mode}|${b.blockerType}`));
  return { totalCount: locks.length, shown: sanitized, omittedCount: Math.max(0, locks.length - sanitized.length) };
}

export function assertProductionDatabaseIdentityMatches(expectedIdentity, actualIdentity) {
  if (!isHistoricalPostgresDatabaseIdentity(expectedIdentity) || !isCanonicalPostgresDatabaseIdentity(actualIdentity)
    || !samePostgresDatabaseIdentity(expectedIdentity, actualIdentity)) {
    throw new Error("Migration blocked: production database identity differs from the signed preflight target.");
  }
  return true;
}

function hasConcretePostgresEndpoint(identity) {
  return isCanonicalPostgresDatabaseIdentity(identity);
}

export function normalizeObjectSignature(signature) {
  if (typeof signature !== "string") return "";

  let normalized = "";
  let pendingSpace = false;
  let quote = null;
  let quoteEscapesBackslash = false;
  let dollarTag = null;
  let lineComment = false;
  let blockCommentDepth = 0;

  const appendCode = (character) => {
    if (pendingSpace && normalized && !normalized.endsWith("(") && !normalized.endsWith(",")) {
      normalized += " ";
    }
    pendingSpace = false;
    normalized += character;
  };

  for (let index = 0; index < signature.length; index += 1) {
    const character = signature[index];

    if (lineComment) {
      if (character === "\n" || character === "\r") {
        lineComment = false;
        pendingSpace = true;
      }
      continue;
    }

    if (blockCommentDepth > 0) {
      if (character === "/" && signature[index + 1] === "*") {
        blockCommentDepth += 1;
        index += 1;
      } else if (character === "*" && signature[index + 1] === "/") {
        blockCommentDepth -= 1;
        index += 1;
        if (blockCommentDepth === 0) pendingSpace = true;
      }
      continue;
    }

    if (quote) {
      normalized += character;
      if (character === quote) {
        if (signature[index + 1] === quote) {
          normalized += signature[index + 1];
          index += 1;
        } else {
          quote = null;
          quoteEscapesBackslash = false;
        }
      } else if (quoteEscapesBackslash && character === "\\" && signature[index + 1] !== undefined) {
        normalized += signature[index + 1];
        index += 1;
      }
      continue;
    }

    if (dollarTag && signature.startsWith(dollarTag, index)) {
      normalized += dollarTag;
      index += dollarTag.length - 1;
      dollarTag = null;
      continue;
    }

    if (character === "-" && signature[index + 1] === "-") {
      lineComment = true;
      index += 1;
      continue;
    }

    if (character === "/" && signature[index + 1] === "*") {
      blockCommentDepth = 1;
      index += 1;
      continue;
    }

    if (/\s/.test(character)) {
      pendingSpace = true;
      continue;
    }

    if (character === "'" || character === '"') {
      appendCode(character);
      quote = character;
      quoteEscapesBackslash = character === "'"
        && /^(?:e|E)$/.test(signature[index - 1] ?? "")
        && !/[A-Za-z0-9_$]/.test(signature[index - 2] ?? "");
      continue;
    }

    if (character === "$") {
      const tag = signature.slice(index).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/)?.[0];
      if (tag) {
        appendCode(tag);
        index += tag.length - 1;
        dollarTag = tag;
        continue;
      }
    }

    if (character === "(") {
      normalized = normalized.trimEnd();
      pendingSpace = false;
      normalized += character;
      continue;
    }

    if (character === ")") {
      normalized = normalized.trimEnd();
      pendingSpace = false;
      normalized += character;
      continue;
    }

    if (character === ",") {
      normalized = normalized.trimEnd();
      normalized += character;
      pendingSpace = true;
      continue;
    }

    appendCode(character);
  }

  return normalized.trim();
}

function migrationState(report, migrationDirectories, { requireStage02 = true, migrationChecksums } = {}) {
  const blockers = [];
  const rows = Array.isArray(report?.migrations) ? report.migrations : [];
  const rowGroups = new Map();
  for (const row of rows) {
    if (!row || typeof row.name !== "string" || !row.name) {
      blockers.push("Production migration history contains an invalid row.");
      continue;
    }
    rowGroups.set(row.name, [...(rowGroups.get(row.name) ?? []), row]);
  }

  const releaseNames = sorted(migrationDirectories);
  const releaseSet = new Set(releaseNames);
  const unexpected = sorted([...rowGroups.keys()].filter((name) => !releaseSet.has(name)));
  if (unexpected.length) blockers.push(`Database contains migration rows absent from this release tree: ${unexpected.join(", ")}.`);

  const failed = [];
  const rolledBack = [];
  const duplicate = [];
  const applied = new Set();
  const reviewedChecksums = new Map(ALL_REVIEWED_MIGRATIONS.map(({ name, sha256 }) => [name, sha256]));
  for (const [name, entries] of rowGroups) {
    const expectedChecksum = entries.length > 1
      ? migrationChecksums?.[name] ?? reviewedChecksums.get(name)
      : undefined;
    const successfulRow = successfulMigrationHistory(entries, expectedChecksum);
    const recovered = entries.length > 1 && successfulRow !== null;
    if (entries.length !== 1 && !recovered) duplicate.push(name);
    for (const row of entries) {
      const validTimestamp = (value) => value === null
        || (typeof value === "string" && Number.isFinite(Date.parse(value)));
      const startMs = Date.parse(row.startedAt ?? "");
      const finishMs = Date.parse(row.finishedAt ?? "");
      const rollbackMs = Date.parse(row.rolledBackAt ?? "");
      if (!/^[a-f0-9]{64}$/.test(String(row.checksum ?? ""))
        || !validTimestamp(row.startedAt) || !row.startedAt
        || !validTimestamp(row.finishedAt) || !validTimestamp(row.rolledBackAt)
        || typeof row.hasLogs !== "boolean" || !/^[a-f0-9]{32}$/.test(String(row.logsFingerprint ?? ""))
        || (row.finishedAt && finishMs < startMs)
        || (row.rolledBackAt && (rollbackMs < startMs || row.finishedAt))) {
        blockers.push(`Production migration history row ${name} has an unknown or malformed execution state.`);
      }
    }
    if (entries.some((row) => row.rolledBackAt) && !recovered) rolledBack.push(name);
    if (entries.some((row) => row.startedAt && !row.finishedAt && !row.rolledBackAt)) failed.push(name);
    if (successfulRow?.startedAt && successfulRow.finishedAt) applied.add(name);
  }
  if (failed.length) blockers.push(`Incomplete/failed migration rows exist: ${sorted(failed).join(", ")}.`);
  if (rolledBack.length) blockers.push(`Rolled-back migration rows require manual review: ${sorted(rolledBack).join(", ")}.`);
  if (duplicate.length) blockers.push(`Duplicate migration history rows require manual review: ${sorted(duplicate).join(", ")}.`);

  for (const migration of requireStage02 ? STAGE_02_MANIFEST.migrations : []) {
    const rowsForName = rowGroups.get(migration.name) ?? [];
    const successfulRow = rowsForName.find((row) => row.finishedAt && !row.rolledBackAt);
    if (successfulRow && successfulRow.checksum !== migration.sha256) {
      blockers.push(`Stage 02 migration ${migration.name} checksum differs from the reviewed Git blob.`);
    } else if (!successfulMigrationHistory(rowsForName, migration.sha256)) {
      blockers.push(`Required Stage 02 migration ${migration.name} is not recorded as successful with valid recovery history.`);
    }
  }

  if (!requireStage02) {
    if (!migrationChecksums || typeof migrationChecksums !== "object" || Array.isArray(migrationChecksums)
      || !sameArray(Object.keys(migrationChecksums), releaseNames)
      || releaseNames.some((name) => !/^[a-f0-9]{64}$/.test(String(migrationChecksums[name] ?? "")))) {
      blockers.push("Exact current-release migration file checksums are unavailable or incomplete.");
    } else {
      for (const [name, entries] of rowGroups) {
        if (entries.some((row) => row.finishedAt && !row.rolledBackAt)
          && entries.some((row) => row.checksum !== migrationChecksums[name])) {
          blockers.push(`Applied migration ${name} checksum differs from its exact release file.`);
        }
      }
    }
  }

  const pending = releaseNames.filter((name) => !applied.has(name));
  return { blockers, rows, rowGroups, applied, pending, failed: sorted(failed), rolledBack: sorted(rolledBack), duplicate: sorted(duplicate), unexpected };
}

async function recoveredMigrationChecksums(report, repositoryPath, releaseSha) {
  const counts = new Map();
  for (const row of Array.isArray(report?.migrations) ? report.migrations : []) {
    if (typeof row?.name === "string") counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  }
  const checksums = {};
  for (const [name, count] of counts) {
    if (count < 2 || !/^\d{14}_[A-Za-z0-9_]+$/.test(name)) continue;
    const blob = readCommittedGitBlob({ repositoryPath, releaseSha, relativePath: `prisma/migrations/${name}/migration.sql` });
    checksums[name] = sha256(blob);
  }
  return checksums;
}

function appendRequiredAppliedMigrationBlockers(manifest, rowGroups, applied, blockers) {
  for (const migration of manifest.requiredAppliedMigrations ?? []) {
    const rowsForName = rowGroups.get(migration.name) ?? [];
    const successfulRow = rowsForName.find((row) => row.finishedAt && !row.rolledBackAt);
    if (successfulRow && successfulRow.checksum !== migration.sha256) {
      blockers.push(`Required prior migration ${migration.name} checksum differs from the reviewed Git blob.`);
    } else if (!successfulMigrationHistory(rowsForName, migration.sha256) || !applied.has(migration.name)) {
      blockers.push(`Required prior migration ${migration.name} is not recorded as successful with valid recovery history.`);
    }
  }
}

export function evaluateProductionPreflight(report, migrationDirectories, manifestId = ACTIVE_ENERGY_UNIFIED_MANIFEST.id, options = {}) {
  const manifest = getProductionMigrationManifest(manifestId);
  const dynamicMigrationSet = manifest.dynamicMigrationSet === true;
  const { blockers, rows, rowGroups, applied, pending, failed, rolledBack, duplicate, unexpected } = migrationState(report, migrationDirectories, {
    requireStage02: !dynamicMigrationSet,
    migrationChecksums: options.migrationChecksums,
  });
  const partialPendingManifestRows = (dynamicMigrationSet ? [] : manifest.migrations)
    .map(({ name }) => name)
    .filter((name) => rowGroups.has(name) && !applied.has(name));
  if (partialPendingManifestRows.length) {
    blockers.push(`Pending manifest migration(s) already have incomplete or unknown history rows: ${sorted(partialPendingManifestRows).join(", ")}.`);
  }
  if (!dynamicMigrationSet) appendRequiredAppliedMigrationBlockers(manifest, rowGroups, applied, blockers);
  const missingManifestDirectories = (dynamicMigrationSet ? [] : manifest.migrations).map(({ name }) => name).filter((name) => !migrationDirectories.includes(name));
  if (missingManifestDirectories.length) blockers.push(`Reviewed manifest migrations are missing from the release tree: ${missingManifestDirectories.join(", ")}.`);
  blockers.push(...evaluateProductionMigrationTree(migrationDirectories, manifestId).blockers);
  const expectedPending = dynamicMigrationSet ? sorted(pending) : sorted(manifest.migrations.map(({ name }) => name));
  if (!dynamicMigrationSet && !sameArray(pending, expectedPending)) blockers.push(`Full release-tree pending set differs from manifest ${manifest.id}: ${sorted(pending).join(", ") || "none"}.`);
  if (manifest.exactPendingMigrations && !sameArray(sorted(pending), sorted(manifest.exactPendingMigrations))) {
    blockers.push(`Pending migration set differs from the exact set of manifest ${manifest.id}: ${sorted(pending).join(", ") || "none"}.`);
  }
  // A manifest may require migrations that must already be completed in history (a data import on an applied schema).
  const missingRequiredApplied = (manifest.requiredAppliedMigrationNames ?? []).filter((name) => !applied.has(name));
  if (missingRequiredApplied.length) {
    blockers.push(`Required completed migration(s) for manifest ${manifest.id} are not applied: ${sorted(missingRequiredApplied).join(", ")}.`);
  }
  const schemaManifest = schemaManifestForAppliedTrainingRelease(manifest, manifestId, sorted(pending), applied);

  const objectRows = Array.isArray(report?.objects) ? report.objects : [];
  const objectNames = objectRows.map((object) => object?.name);
  const expectedObjectNames = getProductionSchemaInventoryObjectNames(manifestId);
  if (!sameArray(objectNames, expectedObjectNames)) blockers.push("Schema inventory names do not exactly match the closed production migration manifests.");
  const objectMap = new Map(objectRows.map((object) => [object?.name, object]));
  if (objectRows.some((object) => object?.present === true && (typeof object.signature !== "string" || !object.signature))) {
    blockers.push("Current schema inventory is missing a signature for an existing reviewed object.");
  }
  const partialObjects = (schemaManifest.partialObjects ?? schemaManifest.postflightObjects).filter((name) => objectMap.get(name)?.present === true);
  if (partialObjects.length) blockers.push(`Migration output objects already exist while the exact migration set is pending: ${partialObjects.join(", ")}.`);
  const requiredAbsentObjectsBefore = new Set(schemaManifest.requiredAbsentObjectsBefore ?? []);
  const presentForbiddenObjects = [...requiredAbsentObjectsBefore].filter((name) => objectMap.get(name)?.present === true);
  if (presentForbiddenObjects.length) blockers.push(`Prior migration output objects should be absent before this migration set: ${presentForbiddenObjects.join(", ")}.`);
  const missingStage02Objects = stage02ObjectNamesFor(manifest).filter((name) => !requiredAbsentObjectsBefore.has(name) && objectMap.get(name)?.present !== true);
  if (missingStage02Objects.length) blockers.push(`Required Stage 02 schema objects are missing: ${missingStage02Objects.join(", ")}.`);
  const missingObjectsBefore = schemaManifest.requiredObjectsBefore.filter((name) => objectMap.get(name)?.present !== true);
  if (missingObjectsBefore.length) blockers.push(`Required pre-migration schema objects are missing: ${missingObjectsBefore.join(", ")}.`);
  const wrongObjectsBefore = Object.entries(schemaManifest.requiredObjectSignatureIncludes ?? {}).filter(([name, fragment]) => {
    const object = objectMap.get(name);
    const signature = canonicalInventorySignature(object);
    return object?.present !== true || typeof object.signature !== "string"
      || typeof signature !== "string"
      || !normalizeObjectSignature(signature).includes(normalizeObjectSignature(fragment));
  }).map(([name]) => name);
  if (wrongObjectsBefore.length) blockers.push(`Required pre-migration schema signatures differ from the reviewed baseline: ${wrongObjectsBefore.join(", ")}.`);
  const wrongExactObjectsBefore = Object.entries(schemaManifest.requiredObjectSignatureEquals ?? {}).filter(([name, expected]) => {
    const object = objectMap.get(name);
    return object?.present !== true || typeof object.signature !== "string"
      || normalizeObjectSignature(canonicalInventorySignature(object)) !== normalizeObjectSignature(expected);
  }).map(([name]) => name);
  if (wrongExactObjectsBefore.length) blockers.push(`Required exact pre-migration schema signatures differ from the reviewed baseline: ${wrongExactObjectsBefore.join(", ")}.`);
  const changedObjectsBefore = Object.entries(schemaManifest.requiredObjectSignatureExcludes ?? {}).filter(([name, fragment]) => {
    const object = objectMap.get(name);
    const signature = canonicalInventorySignature(object);
    return object?.present !== true || typeof object.signature !== "string"
      || typeof signature !== "string"
      || normalizeObjectSignature(signature).includes(normalizeObjectSignature(fragment));
  }).map(([name]) => name);
  if (changedObjectsBefore.length) blockers.push(`Required pre-migration schema objects already contain target migration changes: ${changedObjectsBefore.join(", ")}.`);

  for (const tableName of schemaManifest.requiredTablesBefore) {
    if (report?.tables?.[tableName]?.exists !== true) blockers.push(`Required production baseline table ${tableName} is missing.`);
  }
  if (manifest.id === AUTH_MULTIUSER_MANIFEST.id && report?.profileOneExists !== true) {
    blockers.push("The preserved Profile 1 baseline is missing or could not be verified.");
  }
  const expectedDatabase = options.expectedDatabase ?? "bodycast";
  const expectedRole = options.expectedRole ?? "bodycast";
  if (report?.identity?.database !== expectedDatabase || report?.identity?.role !== expectedRole) blockers.push("Connected database/role identity differs from the reviewed production target.");
  if (!String(report?.identity?.serverVersion ?? "").startsWith("17.")) blockers.push("Production PostgreSQL version differs from the reviewed major version 17.");
  if (!hasConcretePostgresEndpoint(report?.identity)) blockers.push("Production database endpoint identity is incomplete.");

  const preMaintenance = options.preMaintenance === true;
  const onlineExpansion = options.onlineExpansion === true;
  const exactInBodyExpansion = isExactInBodyReportDataExpansion(manifestId, sorted(pending), applied);
  const onlineInBodyExpansionHistory = onlineExpansion
    ? onlineInBodyExpansionHistoryDiagnostics(sorted(pending), applied, migrationDirectories, rows)
    : null;
  if (exactInBodyExpansion && !onlineExpansion) {
    blockers.push("The exact InBody reportData migration requires online expansion mode; maintenance mode is prohibited for this pending set.");
  }
  if (onlineExpansion && !exactInBodyExpansion) {
    blockers.push("Online schema expansion is restricted to the exact pending InBody reportData migration and reviewed prior history.");
  }
  const conflictingLocks = report?.conflictingLocks;
  if (!Array.isArray(conflictingLocks)) {
    blockers.push("DDL-conflicting lock inventory is unknown or malformed.");
  } else if ((!preMaintenance || onlineExpansion) && conflictingLocks.length) {
    blockers.push(`${conflictingLocks.length} lock(s) conflict with the exact migration DDL operations.`);
  }
  const preparedTransactions = report?.preparedTransactions;
  const preparedTransactionIds = new Set();
  const preparedTransactionXids = new Set();
  const preparedTransactionsValid = Array.isArray(preparedTransactions) && preparedTransactions.every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || typeof entry.gid !== "string" || !entry.gid.trim() || Buffer.byteLength(entry.gid, "utf8") >= 200
      || preparedTransactionIds.has(entry.gid)
      || typeof entry.transaction !== "string" || !/^[1-9]\d{0,9}$/.test(entry.transaction)
      || BigInt(entry.transaction) > 4_294_967_295n || preparedTransactionXids.has(entry.transaction)
      || !isValidPreparedTransactionTimestamp(entry.preparedAt)
      || typeof entry.database !== "string" || !entry.database.trim()) return false;
    preparedTransactionIds.add(entry.gid);
    preparedTransactionXids.add(entry.transaction);
    return true;
  });
  if (!preparedTransactionsValid) {
    blockers.push("Prepared transaction state is unknown or prepared-transaction diagnostics are malformed.");
  }
  const writerDrain = preMaintenance || onlineExpansion
    ? evaluateProductionPreMaintenanceReadiness(report, { now: options.now ?? Date.now(), maxAgeMs: options.maxPreMaintenanceAgeMs ?? 30_000 })
    : evaluateProductionWriterDrain(report);
  blockers.push(...writerDrain.blockers);
  const onlineTopology = report?.writerDrain?.topology;
  if (onlineExpansion) {
    if (writerDrain.appState !== "running"
      || onlineTopology?.routeFile?.servingResponse !== true
      || onlineTopology?.routeFile?.maintenanceResponse !== false
      || onlineTopology?.routeFile?.containsReverseProxy !== true) {
      blockers.push("Online InBody expansion requires the exact healthy prior app to remain on the verified serving route.");
    }
    if (!Array.isArray(preparedTransactions) || preparedTransactions.length !== 0) {
      blockers.push("Online InBody expansion is blocked while any prepared transaction exists or its inventory is unknown.");
    }
  }
  if (!/^[a-f0-9]{64}$/.test(String(report?.logicalDataFingerprint ?? ""))) {
    blockers.push("The production logical data fingerprint is missing or malformed.");
  }

  return {
    readyForOwnerAuthorization: (!preMaintenance || onlineExpansion) && blockers.length === 0,
    ...(preMaintenance ? { readyForPreMaintenance: blockers.length === 0 } : {}),
    ...(onlineExpansion ? { readyForOnlineExpansion: blockers.length === 0 } : {}),
    ...(onlineExpansion ? { onlineInBodyExpansionHistory } : {}),
    blockers,
    manifestId: manifest.id,
    expectedPending,
    pending: sorted(pending),
    pendingSetDigest: canonicalSha256(sorted(pending)),
    pendingExactlyExpected: sameArray(pending, expectedPending),
    failed,
    rolledBack,
    duplicate,
    unexpectedMigrations: unexpected,
    partialSchemaObjects: partialObjects,
    unexpectedPreflightObjects: presentForbiddenObjects,
    migrations: rows,
    objects: objectRows,
    identity: report?.identity ?? null,
    tables: report?.tables ?? {},
    programlessSessionCount: report?.programlessSessionCount ?? null,
    readability: report?.readability ?? null,
    logicalDataFingerprint: report?.logicalDataFingerprint ?? null,
    conflictingLocks,
    preparedTransactions: Array.isArray(preparedTransactions) ? preparedTransactions : [],
    writerDrain: report?.writerDrain ?? null,
    writerDrainReady: preMaintenance || onlineExpansion ? false : writerDrain.ready,
    ...(preMaintenance || onlineExpansion ? { preMaintenanceTopologyReady: writerDrain.ready, preMaintenanceAppState: writerDrain.appState ?? null } : {}),
    writerDrainDigest: report?.writerDrain ? canonicalSha256(report.writerDrain) : null,
    diagnostics: { longTransactions: Array.isArray(report?.longTransactions) ? report.longTransactions : [] },
  };
}

export function evaluateProductionPostflight(report, migrationDirectories, manifestId = ACTIVE_ENERGY_UNIFIED_MANIFEST.id, options = {}) {
  const manifest = getProductionMigrationManifest(manifestId);
  const dynamicMigrationSet = manifest.dynamicMigrationSet === true;
  const state = migrationState(report, migrationDirectories, {
    requireStage02: !dynamicMigrationSet,
    migrationChecksums: options.migrationChecksums,
  });
  const blockers = [...state.blockers];
  blockers.push(...evaluateProductionMigrationTree(migrationDirectories, manifestId).blockers);
  if (!dynamicMigrationSet) appendRequiredAppliedMigrationBlockers(manifest, state.rowGroups, state.applied, blockers);
  if (state.pending.length) blockers.push(`Pending migrations remain after DDL: ${state.pending.join(", ")}.`);
  const objectRows = Array.isArray(report?.objects) ? report.objects : [];
  const names = objectRows.map((entry) => entry?.name);
  const expectedObjectNames = getProductionSchemaInventoryObjectNames(manifestId);
  if (!sameArray(names, expectedObjectNames)) blockers.push("Postflight object inventory differs from the closed production migration manifests.");
  const byName = new Map(objectRows.map((entry) => [entry?.name, entry]));
  const expectedAbsent = new Set(manifest.postflightAbsentObjects);
  const missing = manifest.postflightObjects.filter((name) => !expectedAbsent.has(name) && byName.get(name)?.present !== true);
  if (missing.length) blockers.push(`Postflight schema objects are missing: ${missing.join(", ")}.`);
  const missingStage02 = stage02ObjectNamesFor(manifest).filter((name) => !expectedAbsent.has(name) && byName.get(name)?.present !== true);
  if (missingStage02.length) blockers.push(`Stage 02 schema objects are missing after migration: ${missingStage02.join(", ")}.`);
  const missingManifestDirectories = (dynamicMigrationSet ? [] : manifest.migrations).map(({ name }) => name).filter((name) => !migrationDirectories.includes(name));
  if (missingManifestDirectories.length) blockers.push(`Reviewed manifest migrations are missing from the release tree: ${missingManifestDirectories.join(", ")}.`);
  const unexpectedLegacyIndexes = manifest.postflightAbsentObjects.filter((name) => byName.get(name)?.present === true);
  if (unexpectedLegacyIndexes.length) blockers.push(`Legacy Relative Muscle indexes remain after migration: ${unexpectedLegacyIndexes.join(", ")}.`);
  const wrongRelativeMuscleSignatures = Object.entries(manifest.postflightSignatureIncludes).filter(([name, fragment]) => {
    if (expectedAbsent.has(name)) return false;
    const object = byName.get(name);
    const signature = canonicalInventorySignature(object);
    return object?.present !== true || typeof object.signature !== "string"
      || typeof signature !== "string" || !normalizeObjectSignature(signature).includes(normalizeObjectSignature(fragment));
  }).map(([name]) => name);
  if (wrongRelativeMuscleSignatures.length) blockers.push(`Relative Muscle postflight schema signatures differ from the reviewed contract: ${wrongRelativeMuscleSignatures.join(", ")}.`);
  const wrongExactPostflightSignatures = Object.entries(manifest.postflightSignatureEquals ?? {}).filter(([name, expected]) => {
    if (expectedAbsent.has(name)) return false;
    const object = byName.get(name);
    const signature = canonicalInventorySignature(object);
    return object?.present !== true || typeof signature !== "string"
      || normalizeObjectSignature(signature) !== normalizeObjectSignature(expected);
  }).map(([name]) => name);
  if (wrongExactPostflightSignatures.length) blockers.push(`Postflight schema signatures differ from the exact reviewed contract: ${wrongExactPostflightSignatures.join(", ")}.`);
  const expectedDatabase = options.expectedDatabase ?? "bodycast";
  const expectedRole = options.expectedRole ?? "bodycast";
  if (report?.identity?.database !== expectedDatabase || report?.identity?.role !== expectedRole || !String(report?.identity?.serverVersion ?? "").startsWith("17.")
    || !hasConcretePostgresEndpoint(report?.identity)) {
    blockers.push("Postflight database identity differs from the expected target.");
  }
  if (objectRows.some((entry) => entry?.present === true && (typeof entry.signature !== "string" || !entry.signature))) {
    blockers.push("Postflight schema inventory is missing a required object signature.");
  }
  for (const migration of dynamicMigrationSet ? [] : manifest.migrations) {
    const matches = state.rowGroups.get(migration.name) ?? [];
    const successfulRow = successfulMigrationHistory(matches, migration.sha256);
    const finishedRow = matches.find((row) => row.finishedAt && !row.rolledBackAt);
    if (finishedRow && finishedRow.checksum !== migration.sha256) blockers.push(`Migration ${migration.name} checksum differs from the Git blob checksum.`);
    else if (!successfulRow) blockers.push(`Migration ${migration.name} is not recorded as successful with valid recovery history.`);
  }
  return { ready: blockers.length === 0, blockers, manifestId: manifest.id, pending: state.pending, missingObjects: [...missingStage02, ...missing] };
}

const TRAINING_SESSION_CONTEXT_INBODY_PRIOR_MIGRATIONS = Object.freeze([
  "20261128120000_scope_v7_source_invalidation_by_profile",
  "20261129120000_backfill_v7_profile_invalidation",
  "20261202120000_manual_model_recalculation_generation",
  "20261202130000_health_sync_preferences",
  "20261203120000_manual_retrospective_training_date",
  "20261203140000_body_composition_reference_measurement",
  "20261204100000_allow_unquantified_body_composition_reference",
  "20261205120000_add_knee_friendly_training_exercises",
  "20261206120000_store_inbody_report_data",
]);

export function isExactInBodyReportDataExpansion(manifestId, pending, applied) {
  return manifestId === TRAINING_SESSION_CONTEXT_MANIFEST.id
    && sameArray(pending, INBODY_ONLINE_EXPANSION_MIGRATIONS)
    && TRAINING_SESSION_CONTEXT_INBODY_PRIOR_MIGRATIONS.every((name) => applied.has(name))
    && ![...applied].some((name) => isAppliedBeyondInBodyOnlineSet(name));
}

export function onlineInBodyExpansionHistoryDiagnostics(pending, applied, reviewedMigrationNames, migrationRows = []) {
  const pendingNames = Array.isArray(pending) ? sorted(pending) : [];
  const appliedNames = applied instanceof Set ? [...applied] : [];
  const reviewedNames = Array.isArray(reviewedMigrationNames)
    ? sorted(reviewedMigrationNames.filter((name) => typeof name === "string" && /^\d{14}_[A-Za-z0-9_]+$/.test(name)))
    : [];
  const reviewed = new Set(reviewedNames);
  const rows = Array.isArray(migrationRows) ? migrationRows : [];
  const invalidNameRows = rows.filter((row) => !row || typeof row.name !== "string" || row.name.length === 0);
  const unreviewedNameRows = rows.filter((row) => typeof row?.name === "string" && row.name.length > 0 && !reviewed.has(row.name));
  return {
    pendingMatchesExpected: sameArray(pendingNames, INBODY_ONLINE_EXPANSION_MIGRATIONS),
    reviewedMigrationNames: reviewedNames,
    missingPriorMigrations: TRAINING_SESSION_CONTEXT_INBODY_PRIOR_MIGRATIONS.filter((name) => !appliedNames.includes(name)),
    appliedMigrationsAfterTarget: sorted(appliedNames.filter((name) => isAppliedBeyondInBodyOnlineSet(name) && reviewed.has(name))),
    migrationHistoryShape: {
      rowCount: rows.length,
      invalidNameRowCount: invalidNameRows.length,
      unreviewedNameRowCount: unreviewedNameRows.length,
    },
  };
}

// Objects created by the pending online-expansion migrations. 20261209120000 only
// replaces a check constraint outside the reviewed schema inventory.
const INBODY_ONLINE_PENDING_OUTPUT_OBJECTS = Object.freeze([
  "TrainingRefreshJob.dailyRecalculationLocalDate",
]);

export function isTrainingContextOutputsApplied(manifestId, applied) {
  return manifestId === TRAINING_SESSION_CONTEXT_MANIFEST.id
    && TRAINING_SESSION_CONTEXT_APPLIED_OUTPUT_MIGRATIONS.every((name) => applied.has(name));
}

// Production has applied every training-context migration, so their outputs are
// required pre-release state. Only the release's own pending migrations are absent before.
function schemaManifestForAppliedTrainingOutputs(manifest, applied) {
  const outputs = new Set(TRAINING_SESSION_CONTEXT_PENDING_OUTPUT_OBJECTS);
  const requiredObjectSignatureIncludes = { ...manifest.requiredObjectSignatureIncludes };
  const requiredObjectSignatureEquals = { ...manifest.requiredObjectSignatureEquals };
  for (const name of outputs) {
    const exact = TRAINING_SESSION_CONTEXT_PENDING_OUTPUT_SIGNATURES[name];
    if (exact !== undefined) requiredObjectSignatureEquals[name] = exact;
  }
  if (applied.has(V7_VALUE_AWARE_DAILY_SOURCE_MIGRATION)) {
    Object.assign(requiredObjectSignatureEquals, V7_VALUE_AWARE_DAILY_SOURCE_TRIGGER_SIGNATURES);
  }
  return {
    ...manifest,
    requiredObjectsBefore: [...new Set([...manifest.requiredObjectsBefore, ...outputs])].sort(),
    requiredAbsentObjectsBefore: (manifest.requiredAbsentObjectsBefore ?? []).filter((name) => !outputs.has(name)),
    partialObjects: [],
    requiredObjectSignatureIncludes,
    requiredObjectSignatureEquals,
  };
}

function schemaManifestForAppliedTrainingRelease(manifest, manifestId, pending, applied) {
  if (isTrainingContextOutputsApplied(manifestId, applied)) return schemaManifestForAppliedTrainingOutputs(manifest, applied);
  if (!isExactInBodyReportDataExpansion(manifestId, pending, applied)) return manifest;

  // Prior migrations (including 20261206 reportData) are completed history, so
  // their objects are pre-migration state and must match the reviewed
  // post-migration signatures. Only the pending outputs are absent before.
  const pendingOutputs = new Set(INBODY_ONLINE_PENDING_OUTPUT_OBJECTS);
  const requiredAbsentObjectsBefore = [...new Set([
    ...(manifest.requiredAbsentObjectsBefore ?? []).filter((name) => !(manifest.partialObjects ?? []).includes(name)),
    ...INBODY_ONLINE_PENDING_OUTPUT_OBJECTS,
  ])].sort();
  const requiredObjectSignatureIncludes = {
    ...manifest.requiredObjectSignatureIncludes,
    ...manifest.postflightSignatureIncludes,
  };
  const requiredObjectSignatureEquals = {
    ...manifest.requiredObjectSignatureEquals,
    ...manifest.postflightSignatureEquals,
  };
  for (const name of [...requiredAbsentObjectsBefore, ...pendingOutputs]) {
    delete requiredObjectSignatureIncludes[name];
    delete requiredObjectSignatureEquals[name];
  }

  return {
    ...manifest,
    requiredObjectsBefore: [...new Set([
      ...manifest.requiredObjectsBefore,
      ...(manifest.partialObjects ?? []).filter((name) => !pendingOutputs.has(name)),
    ])].sort(),
    requiredAbsentObjectsBefore,
    partialObjects: [...INBODY_ONLINE_PENDING_OUTPUT_OBJECTS],
    requiredObjectSignatureIncludes,
    requiredObjectSignatureEquals,
  };
}

export function verifyRestoredBackup(sourceReport, restoredReport, { requireFingerprintEquality = true } = {}) {
  const blockers = [];
  const sourceFingerprint = sourceReport?.logicalDataFingerprint;
  const restoredFingerprint = restoredReport?.logicalDataFingerprint;
  if (!/^[a-f0-9]{64}$/.test(String(sourceFingerprint ?? ""))
    || !/^[a-f0-9]{64}$/.test(String(restoredFingerprint ?? ""))) {
    blockers.push("Source or restored full logical data fingerprint is missing or invalid.");
  } else if (requireFingerprintEquality && sourceFingerprint !== restoredFingerprint) {
    blockers.push("Restored public-table rows or sequence state differ from the source snapshot.");
  }
  const sourceHistory = canonicalHistory(sourceReport?.migrations);
  const restoredHistory = canonicalHistory(restoredReport?.migrationHistory ?? restoredReport?.migrations);
  const migrationHistoryDifferences = migrationHistoryDifferenceSummary(
    sourceReport?.migrations,
    restoredReport?.migrationHistory ?? restoredReport?.migrations,
  );
  if (!sourceHistory || !restoredHistory) blockers.push("Source or restored migration history is missing.");
  else if (JSON.stringify(sourceHistory) !== JSON.stringify(restoredHistory)) blockers.push("Restored _prisma_migrations rows do not match the source snapshot.");
  if (Array.isArray(sourceReport?.objects) && Array.isArray(restoredReport?.objects)
    && schemaInventoryDigest(sourceReport.objects) !== schemaInventoryDigest(restoredReport.objects)) {
    blockers.push("Restored schema inventory digest differs from the source snapshot.");
  }
  for (const tableName of ["Workout", "Profile", "ModelEpisode", "PhysiologyV7Lifecycle", "DailyModelState", "StrengthDiarySession", "ExerciseCatalog"]) {
    const count = restoredReport?.readability?.[tableName]?.rowCount;
    if (!Number.isSafeInteger(count) || count < 0) blockers.push(`Restored baseline table ${tableName} could not be read.`);
  }
  return {
    verified: blockers.length === 0,
    blockers,
    migrationCount: restoredHistory?.length ?? null,
    migrationHistoryDifferences,
    fingerprintEqualityRequired: requireFingerprintEquality,
    fingerprintEqual: /^[a-f0-9]{64}$/.test(String(sourceFingerprint ?? ""))
      && sourceFingerprint === restoredFingerprint,
  };
}

export function verifyPostflightMatchesRestore(report, restoreResult, migrationDirectories, manifestId = ACTIVE_ENERGY_UNIFIED_MANIFEST.id, options = {}) {
  const result = evaluateProductionPostflight(report, migrationDirectories, manifestId, options);
  const blockers = [...result.blockers];
  if (restoreResult?.verified !== true || restoreResult?.postflightReady !== true) blockers.push("Disposable restored migration validation is not successful.");
  const expected = restoreResult?.postSchemaDigest;
  if (!/^[a-f0-9]{64}$/.test(String(expected ?? ""))) blockers.push("Disposable post-migration schema digest is missing or invalid.");
  else if (schemaInventoryDigest(report.objects) !== expected) blockers.push("Production post-migration schema signatures differ from the verified disposable restore.");
  return { ready: blockers.length === 0, blockers, expectedSchemaDigest: expected ?? null, actualSchemaDigest: Array.isArray(report?.objects) ? schemaInventoryDigest(report.objects) : null };
}

async function readJsonInput(filePath) {
  const content = filePath ? await readFile(filePath, "utf8") : await new Promise((resolve, reject) => {
    let content = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { content += chunk; });
    process.stdin.on("end", () => resolve(content));
    process.stdin.on("error", reject);
  });
  return JSON.parse(content);
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "--verify-restore") {
    if (args.length !== 2) throw new Error("Usage: production-migration-preflight.mjs --verify-restore <source.json> <restored.json>");
    const [source, restored] = await Promise.all(args.map(readJsonInput));
    const result = verifyRestoredBackup(source, restored);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (mode === "--verify-authorization") {
    if (args.length !== 3) throw new Error("Usage: production-migration-preflight.mjs --verify-authorization <envelope.json> <live.json> <keys.json>");
    const [envelope, live, allowlist] = await Promise.all([
      readFile(args[0], "utf8").then((value) => value.trimEnd()), readJsonInput(args[1]), readJsonInput(args[2]),
    ]);
    const result = verifyAuthorizationEnvelope(envelope, { live, allowlist });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (mode === "--execution-integrity") {
    const repositoryPath = path.resolve(args[args.indexOf("--repository") + 1] ?? process.cwd());
    const releaseSha = args[args.indexOf("--release-sha") + 1];
    const manifest = getProductionMigrationManifest(args[args.indexOf("--manifest") + 1] ?? ACTIVE_ENERGY_UNIFIED_MANIFEST.id);
    const ciOnlyManifestOptIn = args.includes("--ci-only-manifest");
    if ((manifest.ciOnly === true) !== ciOnlyManifestOptIn) {
      throw new Error(manifest.ciOnly === true
        ? "CI-only migration manifests require explicit CI-only scope opt-in."
        : "CI-only scope opt-in cannot be used with a production migration manifest.");
    }
    const files = [];
    let migrationLockSha256;
    if (manifest.dynamicMigrationSet === true) {
      const tree = await readCommittedMigrationTree(repositoryPath, releaseSha);
      migrationLockSha256 = tree.migrationLockSha256;
      files.push(...tree.files.map((file) => ({
        ...file, expectedSha256: file.sha256, exactMatch: true,
      })));
    } else {
      const reviewedBlobs = [...new Map([
        ...manifest.migrations,
        ...(manifest.requiredAppliedMigrations ?? []),
      ].map((migration) => [migration.name, migration])).values()];
      for (const migration of reviewedBlobs) {
        const result = await verifyExecutionFileMatchesBlob({ repositoryPath, releaseSha, migration });
        files.push(result);
      }
    }
    const result = { exactExecutionBytes: files.every((item) => item.exactMatch), migrationLockSha256, files };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.exactExecutionBytes) {
      const mismatchCount = files.filter((item) => !item.exactMatch).length;
      process.stderr.write(`Migration execution-integrity check failed (mismatch-count=${mismatchCount}).\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (mode === "--verify-release-tree" || mode === "--preflight" || mode === "--pre-maintenance"
    || mode === "--online-inbody-expansion" || mode === "--postflight") {
    const value = (flag) => { const index = args.indexOf(flag); return index < 0 ? null : args[index + 1]; };
    const manifestId = value("--manifest") ?? ACTIVE_ENERGY_UNIFIED_MANIFEST.id;
    const manifest = getProductionMigrationManifest(manifestId);
    const ciOnlyManifestOptIn = args.includes("--ci-only-manifest");
    if ((manifest.ciOnly === true) !== ciOnlyManifestOptIn) {
      throw new Error(manifest.ciOnly === true
        ? "CI-only migration manifests require explicit CI-only scope opt-in."
        : "CI-only scope opt-in cannot be used with a production migration manifest.");
    }
    const ciOnlyRestoreIdentity = args.includes("--ci-only-restore-identity");
    if (ciOnlyRestoreIdentity && (mode !== "--postflight" || manifest.ciOnly !== true)) {
      throw new Error("The isolated restore identity override is restricted to CI-only migration postflight.");
    }
    const repositoryPath = value("--repository") ?? process.cwd();
    const migrationTreePath = value("--migration-tree") ?? repositoryPath;
    const migrationDirectories = (await readdir(path.resolve(migrationTreePath, "prisma/migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    if (mode === "--verify-release-tree") {
      const result = evaluateProductionMigrationTree(migrationDirectories, manifestId);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (!result.ready) {
        process.stderr.write(`Release migration tree verification failed (blocker-count=${result.blockers.length}).\n`);
        process.exitCode = 1;
      }
      return;
    }
    const reportPath = value("--report");
    const report = await readJsonInput(reportPath);
    const sourceReleaseMarkerJson = value("--source-release-marker-json");
    if (sourceReleaseMarkerJson
      && (!new Set(["--pre-maintenance", "--preflight", "--online-inbody-expansion"]).has(mode) || manifestId !== "training-session-context-v1")) {
      throw new Error("A source release-marker witness is restricted to Training migration preflight.");
    }
    let result;
    let preMaintenanceNow;
    if (mode === "--preflight" || mode === "--pre-maintenance" || mode === "--online-inbody-expansion") {
      const preMaintenance = mode === "--pre-maintenance";
      const onlineExpansion = mode === "--online-inbody-expansion";
      preMaintenanceNow = preMaintenance ? Date.now() : undefined;
      const manifest = getProductionMigrationManifest(manifestId);
      const integrity = [];
      let migrationLockSha256;
      if (manifest.dynamicMigrationSet === true) {
        const tree = await readCommittedMigrationTree(repositoryPath, value("--release-sha"));
        migrationLockSha256 = tree.migrationLockSha256;
        const migrationChecksums = Object.fromEntries(tree.files.map((item) => [item.name, item.sha256]));
        integrity.push(...tree.files.map((item) => ({
          name: item.name, expectedSha256: item.sha256, actualSha256: item.sha256, matches: true, bytes: item.bytes,
        })));
        result = evaluateProductionPreflight(report, migrationDirectories, manifestId, {
          preMaintenance, onlineExpansion, now: preMaintenanceNow, migrationChecksums,
        });
      } else {
        const recoveryChecksums = await recoveredMigrationChecksums(report, repositoryPath, value("--release-sha"));
        result = evaluateProductionPreflight(report, migrationDirectories, manifestId, {
          preMaintenance, onlineExpansion, now: preMaintenanceNow, migrationChecksums: recoveryChecksums,
        });
        const reviewedMigrations = [...new Map([
          ...STAGE_02_MANIFEST.migrations,
          ...manifest.migrations,
          ...(manifest.requiredAppliedMigrations ?? []),
        ].map((migration) => [migration.name, migration])).values()];
        for (const migration of reviewedMigrations) {
          const item = await verifyManifestBlob({ repositoryPath, releaseSha: value("--release-sha"), migration });
          integrity.push({ name: item.name, expectedSha256: item.expectedSha256, actualSha256: item.actualSha256, matches: item.matchesManifest, bytes: item.bytes });
          if (!item.matchesManifest) result.blockers.push(`Committed migration blob ${item.name} differs from the reviewed manifest checksum.`);
        }
      }
      result.blobIntegrity = integrity;
      if (migrationLockSha256) result.migrationLockSha256 = migrationLockSha256;
      if (sourceReleaseMarkerJson) {
        let sourceReleaseMarker;
        try { sourceReleaseMarker = JSON.parse(sourceReleaseMarkerJson); }
        catch { throw new Error("Source release-marker witness is malformed."); }
        const trainingFields = ["schemaVersion", "manifestId", "migrationOriginSha", "deploySha", "state", "workflowRunId",
          "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState", "sourceMarkerDigest",
          "compatibilityDigest", "digest", "liveAppSha"].sort();
        const glossaryFields = ["schemaVersion", "manifestId", "releaseSha", "state", "workflowRunId", "workflowRunAttempt",
          "authorizationId", "lineageDigest", "spawnState", "digest", "liveAppSha"].sort();
        const isGlossarySource = sourceReleaseMarker?.schemaVersion === 2 && sourceReleaseMarker?.manifestId === "glossary-import-v1";
        const expectedFields = isGlossarySource ? glossaryFields : trainingFields;
        const commonValid = sourceReleaseMarker && typeof sourceReleaseMarker === "object" && !Array.isArray(sourceReleaseMarker)
          && JSON.stringify(Object.keys(sourceReleaseMarker).sort()) === JSON.stringify(expectedFields)
          && /^[a-f0-9]{40}$/.test(String(sourceReleaseMarker.liveAppSha ?? ""))
          && /^[a-f0-9]{64}$/.test(String(sourceReleaseMarker.digest ?? ""));
        const trainingValid = sourceReleaseMarker?.schemaVersion === 3
          && new Set(["auth-multiuser-v1", "training-session-context-v1"]).has(sourceReleaseMarker.manifestId)
          && /^[a-f0-9]{40}$/.test(String(sourceReleaseMarker.migrationOriginSha ?? ""))
          && sourceReleaseMarker.state === "app-ready" && sourceReleaseMarker.deploySha === sourceReleaseMarker.liveAppSha
          && /^[a-f0-9]{40}$/.test(String(sourceReleaseMarker.deploySha ?? ""))
          && /^[a-f0-9]{64}$/.test(String(sourceReleaseMarker.compatibilityDigest ?? ""))
          && /^[a-f0-9]{64}$/.test(String(sourceReleaseMarker.sourceMarkerDigest ?? ""));
        const glossaryMarkerText = isGlossarySource ? [
          "schemaVersion=2", `manifestId=${sourceReleaseMarker.manifestId}`, `releaseSha=${sourceReleaseMarker.releaseSha}`,
            `state=${sourceReleaseMarker.state}`, `workflowRunId=${sourceReleaseMarker.workflowRunId}`,
            `workflowRunAttempt=${sourceReleaseMarker.workflowRunAttempt}`, `authorizationId=${sourceReleaseMarker.authorizationId}`,
            `lineageDigest=${sourceReleaseMarker.lineageDigest}`, `spawnState=${sourceReleaseMarker.spawnState}`, "",
        ].join("\n") : "";
        const glossaryValid = isGlossarySource
          && sourceReleaseMarker.releaseSha === "213752fe3e09aed75a5d67b8d9eb23622eeb1302"
          && sourceReleaseMarker.state === "schema-applied"
          && /^[1-9][0-9]*$/.test(String(sourceReleaseMarker.workflowRunId ?? ""))
          && Number.isSafeInteger(sourceReleaseMarker.workflowRunAttempt) && sourceReleaseMarker.workflowRunAttempt > 0
          && /^[A-Za-z0-9-]{16,80}$/.test(String(sourceReleaseMarker.authorizationId ?? ""))
          && /^[a-f0-9]{64}$/.test(String(sourceReleaseMarker.lineageDigest ?? ""))
          && sourceReleaseMarker.spawnState === "started"
          && sha256(glossaryMarkerText) === sourceReleaseMarker.digest;
        if (!commonValid || (!trainingValid && !glossaryValid)) {
          throw new Error("Source release-marker witness is not bound to a valid exact live app-ready marker.");
        }
        result.sourceReleaseMarker = sourceReleaseMarker;
      }
      result.readyForOwnerAuthorization = (!preMaintenance || onlineExpansion) && result.blockers.length === 0;
      if (preMaintenance) result.readyForPreMaintenance = result.blockers.length === 0;
      if (onlineExpansion) result.readyForOnlineExpansion = result.blockers.length === 0;
      result.safeMigrationHistoryDiagnostics = safeMigrationHistoryDiagnostics(result.blockers, migrationDirectories);
      result.safeSchemaMigrationDiagnostics = safeSchemaMigrationDiagnostics(
        result.blockers,
        getProductionSchemaInventoryObjectNames(manifestId),
      );
      result.safePendingMigrationDiagnostics = safePendingMigrationDiagnostics(
        result.pending ?? [],
        migrationDirectories,
      );
    } else {
      const integrity = [];
      const manifest = getProductionMigrationManifest(manifestId);
      const options = ciOnlyRestoreIdentity
        ? { expectedDatabase: "bodycast_restore", expectedRole: "bodycast" }
        : {};
      if (manifest.dynamicMigrationSet === true) {
        const { files } = await readCommittedMigrationTree(repositoryPath, value("--release-sha"));
        options.migrationChecksums = Object.fromEntries(files.map((item) => [item.name, item.sha256]));
        result = evaluateProductionPostflight(report, migrationDirectories, manifestId, options);
        integrity.push(...files.map((item) => ({ ...item, exactMatch: true })));
      } else {
        options.migrationChecksums = await recoveredMigrationChecksums(report, repositoryPath, value("--release-sha"));
        result = evaluateProductionPostflight(report, migrationDirectories, manifestId, options);
        for (const migration of manifest.migrations) {
          const item = await verifyExecutionFileMatchesBlob({ repositoryPath, releaseSha: value("--release-sha"), migration });
          integrity.push(item);
          if (!item.exactMatch) result.blockers.push(item.blocker);
        }
      }
      result.executionFileIntegrity = integrity;
      result.ready = result.blockers.length === 0;
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    const passed = mode === "--preflight" ? result.readyForOwnerAuthorization
      : mode === "--online-inbody-expansion" ? result.readyForOnlineExpansion
      : mode === "--pre-maintenance" ? result.readyForPreMaintenance : result.ready;
    if (!passed) {
      const blockers = Array.isArray(result.blockers) ? result.blockers.filter((blocker) => typeof blocker === "string") : [];
      const categories = safeBlockerCategories(blockers);
      const summary = categories.length ? categories.join(",") : "unclassified";
      const label = mode === "--preflight" ? "Production migration preflight"
        : mode === "--online-inbody-expansion" ? "Production online InBody expansion preflight"
        : mode === "--pre-maintenance" ? "Production pre-maintenance preflight" : "Production migration postflight";
      const checks = mode === "--pre-maintenance" ? `; check-ids=${safePreMaintenanceCheckIds(report, preMaintenanceNow).join(",") || "none"}` : "";
      process.stderr.write(`${label} failed (blocker-count=${blockers.length}; categories=${summary}${checks}).\n`);
      process.exitCode = 1;
    }
    return;
  }
  throw new Error("Usage: production-migration-preflight.mjs --verify-release-tree|--preflight|--pre-maintenance|--online-inbody-expansion|--postflight|--execution-integrity|--verify-restore|--verify-authorization ...");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
