import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AUTH_MULTIUSER_MANIFEST, DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST, TRAINING_MUTATION_LEDGER_MANIFEST, TRAINING_SESSION_CONTEXT_MANIFEST } from "./production-migration-manifests.mjs";
import { PROGRAMLESS_STRENGTH_SESSIONS_CAPABILITY, readProductionAppCapabilitiesAtSha } from "./production-app-capabilities.mjs";

export const AUTH_MULTIUSER_MIGRATION_ORIGIN_SHA = "18e67d53856af1f4742bbe9626abbd005b70e8bf";
export const SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA = "62b6961dde7036100c8af7281e7bfab75bb662db";
export const V4_REPUBLICATION_MIGRATION_ORIGIN_SHA = "8b4a195e8afb67c0a913d0175a030e01cc665732";
export const SCHEMA_DEPLOY_HANDOFF_PROVENANCE = Object.freeze({
  manifestId: "active-energy-unified-v2",
  workflowRunId: "38069108209",
  workflowRunAttempt: 1,
  authorizationId: "123dcfca-64a4-4708-8c3a-3a9f59ed5412",
  lineageDigest: "877d195c9600f760d821eeb8f6f770e307292671a94e549e46dca8c344ee3e2e",
  spawnState: "started",
});
export const V4_REPUBLICATION_HANDOFF_PROVENANCE = Object.freeze({
  manifestId: "unified-v4-republication-v1",
  workflowRunId: "38447647403",
  workflowRunAttempt: 1,
  authorizationId: "4c990873-d8d1-492b-a73d-ca36823e6b79",
  lineageDigest: "ccf2a37b8f255337760cb2156385bac434650fba70af32fe9fc73c0b8e414768",
  spawnState: "started",
});

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const V4_REPUBLICATION_MANIFEST_ID = "unified-v4-republication-v1";
const AUTH_MULTIUSER_MANIFEST_ID = AUTH_MULTIUSER_MANIFEST.id;
const DYNAMIC_WORKOUT_MANIFEST_ID = DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.id;
const TRAINING_MUTATION_LEDGER_MANIFEST_ID = TRAINING_MUTATION_LEDGER_MANIFEST.id;
const TRAINING_SESSION_CONTEXT_MANIFEST_ID = TRAINING_SESSION_CONTEXT_MANIFEST.id;
const DYNAMIC_WORKOUT_NON_RUNTIME_PATH = /^(?:tests\/|docs\/development\/)/;
const TRAINING_SESSION_CONTEXT_NON_RUNTIME_PATH = /^(?:AGENTS\.md$|\.github\/workflows\/|docs\/|scripts\/|tests\/)/;
const V3_STATES = new Set(["schema-applied", "app-ready", "v4-ready", "database-restored", "rollback-app-ready"]);
const DENIED_PATH = /^(?:prisma\/|public\/|scripts\/unified-v[34]|scripts\/physiology|package(?:-lock)?\.json$|next\.config\.[^/]+$|tsconfig(?:\.[^/]+)?\.json$)/;
const ALLOWED_PATH = /^(?:\.github\/workflows\/|tests\/|scripts\/production-release-marker\.(?:sh|mjs)$|scripts\/production-schema-deploy-handoff\.mjs$|scripts\/production-traffic-cutover\.sh$|scripts\/production-full-history-recalculate\.ts$|src\/app\/api\/forecast\/(?:action\/)?route\.ts$|src\/app\/api\/v1\/model\/recalculate\/route\.ts$|src\/lib\/logger\.ts$|src\/modules\/model-episodes\/(?:full-history-recalculation\.service|transient-exercise-water-episode-time-v2)\.ts$|src\/modules\/training\/experimental-transient-exercise-water-shadow\.service\.ts$|docker-compose\.prod\.yml$|Dockerfile$)/;
const V4_RETIRED_WORKFLOW_PATH = ".github/workflows/activate-unified-v4-production.yml";
/** Exact audited Git blobs admitted for this deploy-only compatibility handoff. */
const CONTENT_BOUND_PATHS = Object.freeze({
  "docs/development/production-deploy.md": Object.freeze({
    migrationOriginBlob: "6096de9b780800654046c63c369643a310d5bb56",
    deployBlob: "b1a26cce30fb69fddde0d9fe81dd3bc26e342678",
  }),
  "scripts/ci/production-deploy-gate.ts": Object.freeze({
    migrationOriginBlob: "8d0d5e1d0a7c291daae0ff9cd6a970cfb3085083",
    deployBlob: "451319d5792e92fac02757ad8396c531ad5f19bb",
  }),
  "scripts/production-route-primitives.sh": Object.freeze({
    migrationOriginBlob: "65a51f97bf404d9353b45b1fc33725cb7a582daa",
    deployBlob: "001b5a5de48a17db06ab7e61731b184a3c82dc83",
  }),
  "scripts/deploy.sh": Object.freeze({
    migrationOriginBlob: "14e4caa5645ce8b95c16ecc03b3937bd0e60a1e3",
    deployBlob: "4844bdc0b586f29dbc3b60952717e249a04bbbbc",
  }),
  "scripts/production-app-container-health-wait.sh": Object.freeze({
    migrationOriginBlob: null,
    deployBlob: "b99a87d861d5471336bd0d75f4df49436237df7c",
  }),
  "scripts/production-checkout-diagnostic.sh": Object.freeze({
    migrationOriginBlob: "f19687c65d7e9d3b744890f377ebf6f0c80eebf9",
    deployBlob: "7256cf45844deade0685f82eb470bf79a396c497",
  }),
});
// Exact Prisma metadata-only alignment for indexes already present in the
// training-session-context schema-applied release. Physical schema equality is
// still required by deploy preflight; this binding only permits that reviewed
// schema declaration to cross the release marker.
const TRAINING_SESSION_CONTEXT_CONTENT_BOUND_PATHS = Object.freeze({
  // Origin e3aefc is the pre-training schema; origin 23a066 is the schema of the
  // migrated release e06e62a6 whose V2 marker is live. Both are reviewed origins
  // for the reviewed schema declarations below.
  "prisma/schema.prisma": Object.freeze({
    migrationOriginBlob: Object.freeze([
      "e3aefc249564c4dff61ba9f26227f8c5dc2c2cc7",
      "23a066f6f29d621e3cfeb4141703357fef2c67fd",
      // The live schema-applied marker names origin 03f6450b, whose schema is this blob. The GIN migrations were applied from it.
      "dbbe9e8ef0ec884c4dc0155ee0eabfec66881f5f",
      // Reviewed origin: the schema of main before the food word translation tables (fibre release c7802394).
      "c7802394cabd922dd0c3d8668fb1fced63a95536",
      // Reviewed origin: the schema of main with the food word translation tables (migrations 20261215190000-20261215190200);
      // the sealed agent key migration 20261216120000 is applied from it.
      "bc97ba6cbb3ceee580117fcc49a7d42a4af12e25",
    ]),
    deployBlob: Object.freeze([
      "23a066f6f29d621e3cfeb4141703357fef2c67fd",
      "dbbe9e8ef0ec884c4dc0155ee0eabfec66881f5f",
      // Reviewed: adds the GIN trigram search indexes to the Prisma model (migrations 20261212200000-20261212200300).
      "44e9ba1fa080867cb9baebce036f80717a635b72",
      // Reviewed: adds optional fibre columns and the profile fibre switch (migration 20261214130000).
      "c7802394cabd922dd0c3d8668fb1fced63a95536",
      // Reviewed: adds the food word translation glossary tables and their indexes (migrations 20261215190000-20261215190200).
      "bc97ba6cbb3ceee580117fcc49a7d42a4af12e25",
      // Reviewed: adds the sealed copy of each calorie agent key (migration 20261216120000_calorie_agent_key_sealed_token).
      "af08b5239cf74f1063fd495e21d597e31390a109",
    ]),
  }),
  "src/app/training/exercise-images.ts": Object.freeze({
    migrationOriginBlob: "b7bb17c23ae9a9c890c325e9a10296ea3d3d865c",
    // The reviewed candidate is checked in as CRLF here; allow its exact blob
    // and the equivalent normalized LF blob used by isolated Git fixtures.
    deployBlob: Object.freeze([
      "ab1122833e13918e5172d11996a40c7fc4b291f4",
      "42bf751bd755e57426a8ca1fe7225cc1edfee5d9",
      // Reviewed: adds the two cable exercise images and their catalog and stable-key entries (PR #176).
      // Normalized (LF) and checked-in (CRLF) blobs of the same reviewed content.
      "3faf61531086861905fadf8ccf2aaae33f9b2e92",
      "81c318101cfd81fd825be2334cbc8169633c1409",
    ]),
  }),
  "public/training/exercises/barbell-wrist-curl.svg": Object.freeze({
    migrationOriginBlob: "cca7bd5f388f92fe59e074e2b38fb9db3c7b458e",
    deployBlob: "d2479608fe5d70cf13c64ee80ffdf1c4a3e26cfe",
  }),
  "public/training/exercises/band-assisted-pull-up.svg": Object.freeze({
    migrationOriginBlob: "39d3e9ca6422ea718c2c9f5b9c597c11087752cb",
    deployBlob: "2a754dc49a1b93da23f1b2a68a97b4b111d0e171",
  }),
});
/** Prisma history identity carried by the handoff. */
const CRITICAL_TREES = ["prisma"];
const CRITICAL_FILES = [];
const DYNAMIC_WORKOUT_CRITICAL_TREES = Object.freeze([...CRITICAL_TREES, "src/modules/training", ".github/workflows"]);
const DYNAMIC_WORKOUT_CRITICAL_FILES = Object.freeze([
  ...CRITICAL_FILES,
  "scripts/deploy.sh",
  "scripts/production-release-marker.sh",
  "scripts/production-release-marker.mjs",
  "scripts/production-migration-manifests.mjs",
  "scripts/production-app-capabilities.mjs",
  "scripts/production-app-capabilities.json",
]);
const TRAINING_SESSION_CONTEXT_CRITICAL_TREES = Object.freeze(["prisma/migrations", "src", "public"]);
const TRAINING_SESSION_CONTEXT_CRITICAL_FILES = Object.freeze([
  ...CRITICAL_FILES,
  ".dockerignore",
  "Dockerfile",
  "next.config.ts",
  "tsconfig.json",
]);

function reject(message) {
  throw new Error(`Schema deploy handoff blocked: ${message}`);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function field(line, key) {
  const prefix = `${key}=`;
  if (!line.startsWith(prefix)) reject(`marker field ${key} is not canonical`);
  return line.slice(prefix.length);
}

export function parseSchemaDeployMarker(text) {
  const bytes = Buffer.from(String(text ?? ""), "utf8");
  if (bytes.length === 0 || bytes.length > 4096) reject("marker is missing or oversized");
  const lines = bytes.toString("utf8").replace(/\n$/, "").split("\n");
  if (lines.length === 9 && lines[0] === "schemaVersion=2") {
    const marker = {
      schemaVersion: 2,
      manifestId: field(lines[1], "manifestId"),
      releaseSha: field(lines[2], "releaseSha"),
      state: field(lines[3], "state"),
      workflowRunId: field(lines[4], "workflowRunId"),
      workflowRunAttempt: Number(field(lines[5], "workflowRunAttempt")),
      authorizationId: field(lines[6], "authorizationId"),
      lineageDigest: field(lines[7], "lineageDigest"),
      spawnState: field(lines[8], "spawnState"),
    };
    return { marker, digest: sha256(bytes), bytes };
  }
  if (lines.length === 12 && lines[0] === "schemaVersion=3") {
    const marker = {
      schemaVersion: 3,
      manifestId: field(lines[1], "manifestId"),
      migrationOriginSha: field(lines[2], "migrationOriginSha"),
      deploySha: field(lines[3], "deploySha"),
      state: field(lines[4], "state"),
      workflowRunId: field(lines[5], "workflowRunId"),
      workflowRunAttempt: Number(field(lines[6], "workflowRunAttempt")),
      authorizationId: field(lines[7], "authorizationId"),
      lineageDigest: field(lines[8], "lineageDigest"),
      spawnState: field(lines[9], "spawnState"),
      sourceMarkerDigest: field(lines[10], "sourceMarkerDigest"),
      compatibilityDigest: field(lines[11], "compatibilityDigest"),
    };
    return { marker, digest: sha256(bytes), bytes };
  }
  reject("marker schema is not an admitted migration or deploy handoff");
}

export function matchesPreDdlCaptureMarkerWitness(backupText, currentText, captureTargetSha) {
  if (!SHA.test(String(captureTargetSha ?? ""))) return false;
  let backup;
  let current;
  try {
    backup = parseSchemaDeployMarker(backupText);
    current = parseSchemaDeployMarker(currentText);
  } catch {
    return false;
  }
  const backupMarker = backup.marker;
  const currentMarker = current.marker;
  const backupReleaseSha = backupMarker.schemaVersion === 3 ? backupMarker.deploySha : backupMarker.releaseSha;
  if (backupReleaseSha !== captureTargetSha
    || backupMarker.manifestId !== TRAINING_SESSION_CONTEXT_MANIFEST_ID
    || currentMarker.manifestId !== TRAINING_SESSION_CONTEXT_MANIFEST_ID
    || !["schema-applied", "app-ready"].includes(backupMarker.state)
    || !["schema-applied", "app-ready"].includes(currentMarker.state)
    || backupMarker.workflowRunId !== currentMarker.workflowRunId
    || backupMarker.workflowRunAttempt !== currentMarker.workflowRunAttempt
    || backupMarker.authorizationId !== currentMarker.authorizationId
    || backupMarker.lineageDigest !== currentMarker.lineageDigest
    || backupMarker.spawnState !== currentMarker.spawnState) return false;
  if (currentMarker.schemaVersion === 3) {
    return currentMarker.sourceMarkerDigest === backup.digest
      && DIGEST.test(currentMarker.compatibilityDigest)
      && (backupMarker.schemaVersion === 3
        ? backupMarker.migrationOriginSha === currentMarker.migrationOriginSha
        : backupMarker.releaseSha === currentMarker.migrationOriginSha);
  }
  return backupMarker.schemaVersion === 2 && backupMarker.releaseSha === currentMarker.releaseSha;
}

export function matchesPreDdlCaptureMarkerWitnessChain(captureBackupText, sourceBackupTexts, currentMarkerText, captureTargetSha) {
  if (!SHA.test(String(captureTargetSha ?? ""))) return false;
  let captureBackup;
  let current;
  const backupTexts = Array.isArray(sourceBackupTexts) ? sourceBackupTexts : [sourceBackupTexts];
  if (backupTexts.length > 256) return false;
  try {
    captureBackup = parseSchemaDeployMarker(captureBackupText);
    current = parseSchemaDeployMarker(currentMarkerText);
    if (captureBackup.marker.schemaVersion === 3) validateSchemaDeployHandoffMarker(captureBackupText);
    validateSchemaDeployHandoffMarker(currentMarkerText);
  } catch {
    return false;
  }
  if (current.marker.schemaVersion !== 3
    || !["schema-applied", "app-ready"].includes(current.marker.state)
    || captureBackup.digest === current.digest) return false;

  const targetBackupSha = captureBackup.marker.schemaVersion === 3
    ? captureBackup.marker.deploySha : captureBackup.marker.releaseSha;
  const captureOriginSha = captureBackup.marker.schemaVersion === 3
    ? captureBackup.marker.migrationOriginSha : captureBackup.marker.releaseSha;
  if (targetBackupSha !== captureTargetSha
    || captureBackup.marker.manifestId !== current.marker.manifestId
    || !["schema-applied", "app-ready"].includes(captureBackup.marker.state)
    || captureOriginSha !== current.marker.migrationOriginSha
    || !provenanceMatches(captureBackup.marker, current.marker)) return false;

  const backupsByDigest = new Map();
  for (const backupText of backupTexts) {
    try {
      const backup = parseSchemaDeployMarker(backupText);
      if (backup.marker.schemaVersion === 3) validateSchemaDeployHandoffMarker(backupText);
      const matches = backupsByDigest.get(backup.digest) ?? [];
      matches.push({ ...backup, text: backupText });
      backupsByDigest.set(backup.digest, matches);
    } catch {
      // Unrelated or malformed backup files cannot be used as provenance links.
    }
  }

  let child = { ...current, text: currentMarkerText };
  const visited = new Set([current.digest]);
  for (let depth = 0; depth < 256; depth += 1) {
    const predecessorDigest = child.marker.sourceMarkerDigest;
    if (!DIGEST.test(String(predecessorDigest ?? "")) || visited.has(predecessorDigest)) return false;
    visited.add(predecessorDigest);

    if (predecessorDigest === captureBackup.digest) {
      return matchesPreDdlCaptureMarkerWitness(captureBackupText, child.text, captureTargetSha);
    }

    const predecessors = backupsByDigest.get(predecessorDigest) ?? [];
    if (predecessors.length !== 1) return false;
    const predecessor = predecessors[0];
    if (predecessor.marker.schemaVersion !== 3
      || predecessor.marker.manifestId !== current.marker.manifestId
      || predecessor.marker.migrationOriginSha !== current.marker.migrationOriginSha
      || !["schema-applied", "app-ready"].includes(predecessor.marker.state)
      || !provenanceMatches(predecessor.marker, current.marker)) return false;
    child = predecessor;
  }
  return false;
}

function provenanceMatches(marker, pinned) {
  return marker.manifestId === pinned.manifestId
    && marker.workflowRunId === pinned.workflowRunId
    && marker.workflowRunAttempt === pinned.workflowRunAttempt
    && marker.authorizationId === pinned.authorizationId
    && marker.lineageDigest === pinned.lineageDigest
    && marker.spawnState === pinned.spawnState;
}

function v4SourceMarkerMatches(marker) {
  return marker.schemaVersion === 2
    && marker.releaseSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
    && marker.state === "app-ready"
    && provenanceMatches(marker, V4_REPUBLICATION_HANDOFF_PROVENANCE);
}

function dynamicWorkoutSourceMarkerMatches(marker) {
  return marker.schemaVersion === 2
    && marker.manifestId === DYNAMIC_WORKOUT_MANIFEST_ID
    && SHA.test(String(marker.releaseSha ?? ""))
    && marker.state === "app-ready"
    && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
    && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
    && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
    && DIGEST.test(String(marker.lineageDigest ?? ""))
    && marker.spawnState === "started";
}

function authMultiuserSourceMarkerMatches(marker) {
  return marker.schemaVersion === 2
    && marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID
    && SHA.test(String(marker.releaseSha ?? ""))
    && marker.state === "app-ready"
    && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
    && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
    && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
    && DIGEST.test(String(marker.lineageDigest ?? ""))
    && marker.spawnState === "started";
}

function trainingMutationSourceMarkerMatches(marker) {
  return marker.schemaVersion === 2
    && marker.manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID
    && SHA.test(String(marker.releaseSha ?? ""))
    && marker.state === "schema-applied"
    && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
    && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
    && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
    && DIGEST.test(String(marker.lineageDigest ?? ""))
    && marker.spawnState === "started";
}

function trainingSessionContextSourceMarkerMatches(marker, { allowAppReady = false } = {}) {
  // app-ready is admitted only for a candidate other than the migration SHA: a
  // healthy candidate writes it over the same schema-applied lineage. Same-SHA
  // app-ready markers stay rejected (acknowledged contract).
  return marker.schemaVersion === 2
    && marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID
    && SHA.test(String(marker.releaseSha ?? ""))
    && (marker.state === "schema-applied" || (allowAppReady && marker.state === "app-ready"))
    && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
    && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
    && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
    && DIGEST.test(String(marker.lineageDigest ?? ""))
    && marker.spawnState === "started";
}

/** The migrated release is already serving, so a later candidate is an app-only release. */
function servingTrainingMarkerAdmitsLaterRelease(marker, deploySha) {
  return marker.state === "app-ready" && marker.releaseSha !== deploySha
    && trainingSessionContextSourceMarkerMatches(marker, { allowAppReady: true });
}

function trainingMutationSourceDigest(marker) {
  const sourceText = [
    "schemaVersion=2",
    `manifestId=${TRAINING_MUTATION_LEDGER_MANIFEST_ID}`,
    `releaseSha=${marker.migrationOriginSha}`,
    "state=schema-applied",
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    "spawnState=started",
    "",
  ].join("\n");
  return sha256(Buffer.from(sourceText, "utf8"));
}

function admittedV3Marker(marker) {
  if (marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID || marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID) {
    return SHA.test(String(marker.migrationOriginSha ?? ""))
      && SHA.test(String(marker.deploySha ?? ""))
      && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
      && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
      && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
      && DIGEST.test(String(marker.lineageDigest ?? ""))
      && marker.spawnState === "started"
      && DIGEST.test(String(marker.sourceMarkerDigest ?? ""))
      && DIGEST.test(String(marker.compatibilityDigest ?? ""));
  }
  if (marker.manifestId === DYNAMIC_WORKOUT_MANIFEST_ID) {
    return SHA.test(String(marker.migrationOriginSha ?? ""))
      && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
      && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
      && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
      && DIGEST.test(String(marker.lineageDigest ?? ""));
  }
  if (marker.manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID) {
    return SHA.test(String(marker.migrationOriginSha ?? ""))
      && marker.deploySha === marker.migrationOriginSha
      && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
      && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
      && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
      && DIGEST.test(String(marker.lineageDigest ?? ""))
      && DIGEST.test(String(marker.sourceMarkerDigest ?? ""))
      && trainingMutationSourceDigest(marker) === marker.sourceMarkerDigest;
  }
  if (marker.migrationOriginSha === SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA) {
    return marker.manifestId === SCHEMA_DEPLOY_HANDOFF_PROVENANCE.manifestId
      && provenanceMatches(marker, SCHEMA_DEPLOY_HANDOFF_PROVENANCE);
  }
  return marker.migrationOriginSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
    && provenanceMatches(marker, V4_REPUBLICATION_HANDOFF_PROVENANCE);
}

export function compatibilityDigest(input) {
  const evidence = {
    migrationOriginSha: input.migrationOriginSha,
    deploySha: input.deploySha,
    changedPaths: [...input.changedPaths].sort(),
    criticalObjects: input.criticalObjects,
  };
  const contentBoundPaths = input.changedPathObjects ?? {};
  if (Object.keys(contentBoundPaths).length > 0) {
    evidence.changedPathObjects = Object.fromEntries(Object.keys(contentBoundPaths).sort().map((objectPath) => [
      objectPath,
      {
        migrationOriginBlob: contentBoundPaths[objectPath].migrationOriginBlob,
        deployBlob: contentBoundPaths[objectPath].deployBlob,
      },
    ]));
  }
  return sha256(Buffer.from(JSON.stringify(evidence), "utf8"));
}

export function serializeSchemaDeployHandoff(marker) {
  const text = [
    "schemaVersion=3",
    `manifestId=${marker.manifestId}`,
    `migrationOriginSha=${marker.migrationOriginSha}`,
    `deploySha=${marker.deploySha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    `sourceMarkerDigest=${marker.sourceMarkerDigest}`,
    `compatibilityDigest=${marker.compatibilityDigest}`,
  ].join("\n") + "\n";
  const parsed = parseSchemaDeployMarker(text);
  if (parsed.marker.schemaVersion !== 3 || parsed.marker.migrationOriginSha !== marker.migrationOriginSha
    || parsed.marker.deploySha !== marker.deploySha || parsed.marker.state !== marker.state) {
    reject("serialized handoff did not round-trip");
  }
  return Buffer.from(text, "utf8");
}

function assertChangedPathEvidence(changedPaths, changedPathObjects) {
  if (!Array.isArray(changedPaths) || !changedPaths.every((changed) => typeof changed === "string")) {
    reject("compatibility evidence is incomplete");
  }
  if (changedPathObjects !== undefined
    && (!changedPathObjects || typeof changedPathObjects !== "object" || Array.isArray(changedPathObjects))) {
    reject("content-bound path evidence is malformed");
  }
  if (new Set(changedPaths).size !== changedPaths.length) reject("compatibility path evidence is duplicated");
  const suppliedPaths = Object.keys(changedPathObjects ?? {});
  if (suppliedPaths.some((objectPath) => !changedPaths.includes(objectPath))) {
    reject("content-bound path evidence includes an unchanged path");
  }
}

function assertCompatibleChangedPaths(changedPaths, changedPathObjects, contentBoundPaths = CONTENT_BOUND_PATHS, unboundNonRuntimePath) {
  assertChangedPathEvidence(changedPaths, changedPathObjects);
  const contentBoundChangedPaths = changedPaths.filter((changed) => Object.hasOwn(contentBoundPaths, changed)).sort();
  const suppliedContentBoundPaths = changedPathObjects && typeof changedPathObjects === "object" && !Array.isArray(changedPathObjects)
    ? Object.keys(changedPathObjects).sort()
    : [];
  if (contentBoundChangedPaths.length !== suppliedContentBoundPaths.length
    || contentBoundChangedPaths.some((objectPath, index) => objectPath !== suppliedContentBoundPaths[index])) {
    reject("content-bound path evidence is incomplete or unexpected");
  }
  for (const changed of changedPaths) {
    const reviewedBlobs = contentBoundPaths[changed];
    if (changed.length === 0 || (!reviewedBlobs && DENIED_PATH.test(changed))) {
      reject(`path ${changed} is outside the reviewed deploy compatibility allowlist`);
    }
    const proof = changedPathObjects?.[changed];
    if (reviewedBlobs) {
      const allowedDeployBlobs = Array.isArray(reviewedBlobs.deployBlob)
        ? reviewedBlobs.deployBlob
        : [reviewedBlobs.deployBlob];
      const allowedOriginBlobs = Array.isArray(reviewedBlobs.migrationOriginBlob)
        ? reviewedBlobs.migrationOriginBlob
        : [reviewedBlobs.migrationOriginBlob];
      if (!proof || typeof proof !== "object" || Array.isArray(proof)
        || Object.keys(proof).sort().join(",") !== "deployBlob,migrationOriginBlob"
        || allowedDeployBlobs.length === 0
        || allowedDeployBlobs.some((blob) => typeof blob !== "string" || !/^[a-f0-9]{40}$/.test(blob))
        || (reviewedBlobs.migrationOriginBlob === null
          ? proof.migrationOriginBlob !== null
          : typeof proof.migrationOriginBlob !== "string" || !/^[a-f0-9]{40}$/.test(proof.migrationOriginBlob))
        || typeof proof.deployBlob !== "string" || !/^[a-f0-9]{40}$/.test(proof.deployBlob)
        || !allowedOriginBlobs.includes(proof.migrationOriginBlob)
        || !allowedDeployBlobs.includes(proof.deployBlob)) {
        reject(`path ${changed} does not match its exact reviewed content binding`);
      }
      continue;
    }
    if (unboundNonRuntimePath) {
      if (unboundNonRuntimePath.test(changed)) continue;
      reject(`path ${changed} is not allowlisted for this schema handoff`);
    }
    if (ALLOWED_PATH.test(changed)) continue;
    reject(`path ${changed} is outside the reviewed deploy compatibility allowlist`);
  }
}

function assertCriticalObjects(criticalObjects, trees = CRITICAL_TREES, files = CRITICAL_FILES) {
  if (!criticalObjects || typeof criticalObjects !== "object" || Array.isArray(criticalObjects)) {
    reject("compatibility evidence is incomplete");
  }
  for (const objectPath of [...trees, ...files]) {
    if (typeof criticalObjects[objectPath] !== "string" || !/^[a-f0-9]{40}$/.test(criticalObjects[objectPath])) {
      reject(`critical object proof for ${objectPath} is incomplete`);
    }
  }
}

function buildHandoffWrite({
  observed,
  migrationOriginSha,
  deploySha,
  state,
  changedPaths,
  changedPathObjects,
  criticalObjects,
  workflowRunId,
  workflowRunAttempt,
  authorizationId,
  lineageDigest,
  spawnState,
  provenance,
  criticalTrees,
  criticalFiles,
}) {
  assertChangedPathEvidence(changedPaths, changedPathObjects);
  const trainingSessionContextRelease = provenance.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID;
  assertCriticalObjects(criticalObjects,
    criticalTrees ?? (trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_TREES : CRITICAL_TREES),
    criticalFiles ?? (trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_FILES : CRITICAL_FILES));
  const digest = compatibilityDigest({
    migrationOriginSha,
    deploySha,
    changedPaths,
    changedPathObjects,
    criticalObjects,
  });
  const next = {
    manifestId: provenance.manifestId,
    migrationOriginSha,
    deploySha,
    state,
    workflowRunId,
    workflowRunAttempt,
    authorizationId,
    lineageDigest,
    spawnState,
    sourceMarkerDigest: observed.digest,
    compatibilityDigest: digest,
  };
  return {
    action: "write",
    marker: next,
    sourceDigest: observed.digest,
    compatibilityDigest: digest,
    bytes: serializeSchemaDeployHandoff(next),
  };
}

export function evaluateSchemaDeployHandoff({ markerText, deploySha, changedPaths, changedPathObjects, isAncestor, criticalObjects }) {
  if (!SHA.test(String(deploySha ?? ""))) reject("deploy candidate SHA is malformed");
  const observed = parseSchemaDeployMarker(markerText);
  const marker = observed.marker;
  if (marker.schemaVersion === 2 && marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID) {
    if (!trainingSessionContextSourceMarkerMatches(marker, { allowAppReady: marker.releaseSha !== deploySha })) {
      reject("training session-context migration marker lineage or state is not admitted");
    }
    if (marker.releaseSha === deploySha) {
      return { action: "not-needed", marker, sourceDigest: observed.digest };
    }
    const appOnly = servingTrainingMarkerAdmitsLaterRelease(marker, deploySha);
    if (!appOnly) {
      assertCompatibleChangedPaths(changedPaths, changedPathObjects,
        TRAINING_SESSION_CONTEXT_CONTENT_BOUND_PATHS, TRAINING_SESSION_CONTEXT_NON_RUNTIME_PATH);
      assertCriticalObjects(criticalObjects, TRAINING_SESSION_CONTEXT_CRITICAL_TREES, TRAINING_SESSION_CONTEXT_CRITICAL_FILES);
    }
    if (isAncestor !== true) reject("Training session-context deploy candidate is not a descendant of its migration SHA");
    return buildHandoffWrite({
      observed,
      migrationOriginSha: marker.releaseSha,
      deploySha,
      state: "schema-applied",
      changedPaths,
      changedPathObjects,
      criticalObjects,
      workflowRunId: marker.workflowRunId,
      workflowRunAttempt: marker.workflowRunAttempt,
      authorizationId: marker.authorizationId,
      lineageDigest: marker.lineageDigest,
      spawnState: marker.spawnState,
      provenance: { manifestId: TRAINING_SESSION_CONTEXT_MANIFEST_ID },
      criticalTrees: appOnly ? CRITICAL_TREES : undefined,
      criticalFiles: appOnly ? CRITICAL_FILES : undefined,
      contentBoundPaths: TRAINING_SESSION_CONTEXT_CONTENT_BOUND_PATHS,
      unboundNonRuntimePath: TRAINING_SESSION_CONTEXT_NON_RUNTIME_PATH,
    });
  }
  if (marker.schemaVersion === 2 && marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID) {
    if (!authMultiuserSourceMarkerMatches(marker)) {
      reject("Auth migration marker run, lineage, origin, or state is not admitted");
    }
    assertCriticalObjects(criticalObjects);
    if (deploySha === marker.releaseSha) reject("an app-ready Auth marker cannot be reused as a schema-applied deploy marker");
    return buildHandoffWrite({
      observed,
      migrationOriginSha: marker.releaseSha,
      deploySha,
      state: "schema-applied",
      changedPaths,
      changedPathObjects,
      criticalObjects,
      workflowRunId: marker.workflowRunId,
      workflowRunAttempt: marker.workflowRunAttempt,
      authorizationId: marker.authorizationId,
      lineageDigest: marker.lineageDigest,
      spawnState: marker.spawnState,
      provenance: { manifestId: AUTH_MULTIUSER_MANIFEST_ID },
    });
  }
  if (marker.schemaVersion === 2 && marker.manifestId === DYNAMIC_WORKOUT_MANIFEST_ID) {
    if (marker.state === "schema-applied" && marker.releaseSha === deploySha
      && marker.spawnState === "started" && /^[1-9][0-9]{0,19}$/.test(String(marker.workflowRunId ?? ""))
      && Number.isSafeInteger(marker.workflowRunAttempt) && marker.workflowRunAttempt > 0
      && /^[A-Za-z0-9-]{16,80}$/.test(String(marker.authorizationId ?? ""))
      && DIGEST.test(String(marker.lineageDigest ?? ""))) {
      return { action: "not-needed", marker, sourceDigest: observed.digest };
    }
    if (!dynamicWorkoutSourceMarkerMatches(marker)) {
      reject("programless-workout migration marker run, lineage, origin, or state is not admitted");
    }
    assertCompatibleChangedPaths(changedPaths, changedPathObjects, Object.freeze({}), DYNAMIC_WORKOUT_NON_RUNTIME_PATH);
    assertCriticalObjects(criticalObjects, DYNAMIC_WORKOUT_CRITICAL_TREES, DYNAMIC_WORKOUT_CRITICAL_FILES);
    if (isAncestor !== true) reject("deploy candidate is not a descendant of the programless-workout migration origin");
    if (deploySha === marker.releaseSha) reject("an app-ready migration marker cannot be reused as a schema-applied deploy marker");
    return buildHandoffWrite({
      observed,
      migrationOriginSha: marker.releaseSha,
      deploySha,
      state: "schema-applied",
      changedPaths,
      changedPathObjects,
      criticalObjects,
      workflowRunId: marker.workflowRunId,
      workflowRunAttempt: marker.workflowRunAttempt,
      authorizationId: marker.authorizationId,
      lineageDigest: marker.lineageDigest,
      spawnState: marker.spawnState,
      provenance: { manifestId: DYNAMIC_WORKOUT_MANIFEST_ID },
      contentBoundPaths: Object.freeze({}),
      unboundNonRuntimePath: DYNAMIC_WORKOUT_NON_RUNTIME_PATH,
    });
  }
  if (marker.schemaVersion === 2 && marker.manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID) {
    if (!trainingMutationSourceMarkerMatches(marker)) {
      reject("Training migration marker run, attempt, authorization lineage, release SHA, or state is not admitted");
    }
    if (deploySha !== marker.releaseSha) {
      reject("Training schema handoff requires the app deploy SHA to equal the exact migration release SHA");
    }
    assertCompatibleChangedPaths(changedPaths, changedPathObjects, Object.freeze({}));
    assertCriticalObjects(criticalObjects);
    if (isAncestor !== true) reject("Training app deploy is not the exact migration release commit");
    return buildHandoffWrite({
      observed,
      migrationOriginSha: marker.releaseSha,
      deploySha,
      state: "schema-applied",
      changedPaths,
      changedPathObjects,
      criticalObjects,
      workflowRunId: marker.workflowRunId,
      workflowRunAttempt: marker.workflowRunAttempt,
      authorizationId: marker.authorizationId,
      lineageDigest: marker.lineageDigest,
      spawnState: marker.spawnState,
      provenance: { manifestId: TRAINING_MUTATION_LEDGER_MANIFEST_ID },
      contentBoundPaths: Object.freeze({}),
    });
  }
  if (marker.schemaVersion === 2 && marker.manifestId === V4_REPUBLICATION_MANIFEST_ID
    && marker.releaseSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
    && marker.releaseSha === deploySha && marker.state === "schema-applied"
    && provenanceMatches(marker, V4_REPUBLICATION_HANDOFF_PROVENANCE)) {
    return { action: "not-needed", marker, sourceDigest: observed.digest };
  }
  if (v4SourceMarkerMatches(marker)) {
    assertCriticalObjects(criticalObjects);
    if (deploySha === marker.releaseSha) reject("an app-ready migration marker cannot be reused as a schema-applied deploy marker");
    return buildHandoffWrite({
      observed,
      migrationOriginSha: marker.releaseSha,
      deploySha,
      state: "schema-applied",
      changedPaths,
      changedPathObjects,
      criticalObjects,
      workflowRunId: marker.workflowRunId,
      workflowRunAttempt: marker.workflowRunAttempt,
      authorizationId: marker.authorizationId,
      lineageDigest: marker.lineageDigest,
      spawnState: marker.spawnState,
      provenance: V4_REPUBLICATION_HANDOFF_PROVENANCE,
    });
  }
  if (marker.schemaVersion === 2 && marker.manifestId === V4_REPUBLICATION_MANIFEST_ID) {
    reject("V4 migration marker run, lineage, origin, or state does not match the admitted DDL execution");
  }
  if (marker.schemaVersion === 3) {
    if (!admittedV3Marker(marker) || !V3_STATES.has(marker.state)
      || marker.spawnState !== "started" || !DIGEST.test(marker.sourceMarkerDigest) || !DIGEST.test(marker.compatibilityDigest)) {
      reject("existing handoff provenance is malformed");
    }
    const authMultiuserRelease = marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID;
    const v4Release = marker.migrationOriginSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA;
    const dynamicWorkoutRelease = marker.manifestId === DYNAMIC_WORKOUT_MANIFEST_ID;
    const trainingRelease = marker.manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID;
    const trainingSessionContextRelease = marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID;
    const appOnlyV3Release = authMultiuserRelease
      || (trainingSessionContextRelease && (marker.state === "app-ready" || marker.state === "schema-applied"));
    const contentBoundPaths = appOnlyV3Release || v4Release || dynamicWorkoutRelease || trainingRelease
      ? Object.freeze({})
      : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CONTENT_BOUND_PATHS : CONTENT_BOUND_PATHS;
    const unboundNonRuntimePath = dynamicWorkoutRelease ? DYNAMIC_WORKOUT_NON_RUNTIME_PATH
      : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_NON_RUNTIME_PATH
      : undefined;
    if (!appOnlyV3Release && !v4Release) {
      assertCompatibleChangedPaths(changedPaths, changedPathObjects, contentBoundPaths, unboundNonRuntimePath);
    }
    assertCriticalObjects(criticalObjects,
      dynamicWorkoutRelease ? DYNAMIC_WORKOUT_CRITICAL_TREES
        : appOnlyV3Release ? CRITICAL_TREES
          : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_TREES
            : CRITICAL_TREES,
      dynamicWorkoutRelease ? DYNAMIC_WORKOUT_CRITICAL_FILES
        : appOnlyV3Release ? CRITICAL_FILES
          : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_FILES
            : CRITICAL_FILES);
    if (isAncestor !== true && !appOnlyV3Release && !v4Release) reject("deploy candidate is not a descendant of the migration origin");
    if (trainingRelease && marker.migrationOriginSha !== deploySha) {
      reject("Training handoff replay requires the exact same migration and app deploy SHA");
    }
    if (marker.deploySha === deploySha) {
      const recomputed = compatibilityDigest({
        migrationOriginSha: marker.migrationOriginSha,
        deploySha: marker.deploySha,
        changedPaths,
        changedPathObjects,
        criticalObjects,
      });
      if (marker.compatibilityDigest !== recomputed && !appOnlyV3Release && !v4Release) {
        reject("existing handoff does not match this deploy candidate");
      }
      return { action: "replay", marker, sourceDigest: observed.digest, compatibilityDigest: recomputed };
    }
    if (marker.state !== "schema-applied" && marker.state !== "app-ready") {
      reject("existing handoff state cannot advance to another deploy candidate");
    }
    return buildHandoffWrite({
      observed,
      migrationOriginSha: marker.migrationOriginSha,
      deploySha,
      state: "schema-applied",
      changedPaths,
      changedPathObjects,
      criticalObjects,
      provenance: marker,
      workflowRunId: marker.workflowRunId,
      workflowRunAttempt: marker.workflowRunAttempt,
      authorizationId: marker.authorizationId,
      lineageDigest: marker.lineageDigest,
      spawnState: marker.spawnState,
      criticalTrees: dynamicWorkoutRelease ? DYNAMIC_WORKOUT_CRITICAL_TREES
        : appOnlyV3Release ? CRITICAL_TREES
          : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_TREES
            : CRITICAL_TREES,
      criticalFiles: dynamicWorkoutRelease ? DYNAMIC_WORKOUT_CRITICAL_FILES
        : appOnlyV3Release ? CRITICAL_FILES
          : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_FILES
            : CRITICAL_FILES,
    });
  }
  if (!provenanceMatches(marker, SCHEMA_DEPLOY_HANDOFF_PROVENANCE)) reject("marker authorization, lineage, or migration provenance does not match the admitted release");
  if (marker.schemaVersion !== 2 || marker.state !== "schema-applied" || marker.releaseSha !== SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA) {
    reject("only the admitted schema-applied migration origin can be handed off");
  }
  if (deploySha === marker.releaseSha) return { action: "not-needed", marker, sourceDigest: observed.digest };
  if (isAncestor !== true) reject("deploy candidate is not a descendant of the migration origin");
  assertCompatibleChangedPaths(changedPaths, changedPathObjects);
  return buildHandoffWrite({
    observed,
    migrationOriginSha: marker.releaseSha,
    deploySha,
    state: "schema-applied",
    changedPaths,
    changedPathObjects,
    criticalObjects,
    workflowRunId: marker.workflowRunId,
    workflowRunAttempt: marker.workflowRunAttempt,
    authorizationId: marker.authorizationId,
    lineageDigest: marker.lineageDigest,
    spawnState: marker.spawnState,
    provenance: SCHEMA_DEPLOY_HANDOFF_PROVENANCE,
  });
}

export function validateSchemaDeployHandoffMarker(markerText) {
  const marker = parseSchemaDeployMarker(markerText).marker;
  if (marker.schemaVersion !== 3 || !V3_STATES.has(marker.state) || marker.spawnState !== "started"
    || !DIGEST.test(marker.sourceMarkerDigest) || !DIGEST.test(marker.compatibilityDigest)
    || !admittedV3Marker(marker)) {
    reject("schema deploy handoff marker provenance is not admitted");
  }
  return marker;
}

export function validateAuthMarkerForTrainingMigrationHandoff(markerText, { liveAppSha }) {
  const parsed = parseSchemaDeployMarker(markerText);
  const marker = parsed.marker;
  if (marker.schemaVersion !== 3 || marker.manifestId !== AUTH_MULTIUSER_MANIFEST_ID
    || marker.state !== "app-ready" || marker.deploySha !== liveAppSha
    || marker.migrationOriginSha !== AUTH_MULTIUSER_MIGRATION_ORIGIN_SHA
    || !admittedV3Marker(marker)) {
    reject("Training migration predecessor is not the exact live Auth app-ready handoff");
  }
  return Object.freeze({
    ...marker,
    digest: parsed.digest,
  });
}

/**
 * A later Training schema migration may follow an already-applied Training
 * schema release. In that case the durable marker is the current Training
 * app-ready marker, not the original Auth marker. Accept either predecessor
 * only when it is cryptographically admitted and bound to the exact live app.
 */
export function validateTrainingMigrationSourceMarkerForHandoff(markerText, { liveAppSha, repositoryPath }) {
  const parsed = parseSchemaDeployMarker(markerText);
  if (parsed.marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID) {
    return Object.freeze({
      ...validateAuthMarkerForTrainingMigrationHandoff(markerText, { liveAppSha }),
      digest: parsed.digest,
    });
  }
  const marker = parsed.marker;
  const retainedTrainingV3AppReady = marker.schemaVersion === 3
    && marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID && marker.state === "app-ready";
  if (!retainedTrainingV3AppReady) {
    // No retained Training V3 app-ready predecessor: nothing to bind, so no predecessor gate applies.
    return null;
  }
  // A retained Training V3 app-ready marker must bind to the exact live app. A stale one is never silently skipped.
  if (marker.deploySha !== liveAppSha || !admittedV3Marker(marker)) {
    reject("Training migration predecessor is not the exact live app-ready schema handoff");
  }
  if (typeof repositoryPath !== "string" || repositoryPath.length === 0) {
    reject("Training app-ready predecessor compatibility requires the exact release repository");
  }
  const appOnlyCompatibility = readCompatibilityForMarker(repositoryPath, marker, liveAppSha);
  const appOnlyDigest = compatibilityDigest({
    migrationOriginSha: marker.migrationOriginSha,
    deploySha: liveAppSha,
    ...appOnlyCompatibility,
  });
  let matchesDigest = marker.compatibilityDigest === appOnlyDigest;
  if (!matchesDigest) {
    try {
      const legacyCompatibility = readGitCompatibility(
        repositoryPath, liveAppSha, marker.migrationOriginSha, TRAINING_SESSION_CONTEXT_MANIFEST_ID,
      );
      matchesDigest = marker.compatibilityDigest === compatibilityDigest({
        migrationOriginSha: marker.migrationOriginSha,
        deploySha: liveAppSha,
        ...legacyCompatibility,
      });
    } catch {
      matchesDigest = false;
    }
  }
  if (!matchesDigest) {
    reject("Training app-ready predecessor compatibility digest does not match the exact live release");
  }
  return Object.freeze({ ...marker, digest: parsed.digest });
}

export function validateTrainingCaptureMarkerWitness({
  markerText, preflightResult, expectedReleaseSha, liveAppSha, repositoryPath,
}) {
  if (!preflightResult || typeof preflightResult !== "object" || Array.isArray(preflightResult)
    || preflightResult.manifestId !== TRAINING_SESSION_CONTEXT_MANIFEST_ID
    || preflightResult.preflightMode !== "pre-maintenance"
    || !SHA.test(String(expectedReleaseSha ?? "")) || preflightResult.releaseSha !== expectedReleaseSha
    || preflightResult.readyForOwnerAuthorization !== false
    || preflightResult.readyForPreMaintenance !== true
    || !Array.isArray(preflightResult.blockers) || preflightResult.blockers.length !== 0) {
    reject("Training capture requires successful exact-SHA Training pre-maintenance evidence");
  }
  const witness = preflightResult.sourceReleaseMarker;
  const fields = ["schemaVersion", "manifestId", "migrationOriginSha", "deploySha", "state", "workflowRunId",
    "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState", "sourceMarkerDigest",
    "compatibilityDigest", "digest", "liveAppSha"];
  if (!witness || typeof witness !== "object" || Array.isArray(witness)
    || JSON.stringify(Object.keys(witness).sort()) !== JSON.stringify([...fields].sort())) {
    reject("Training capture lacks the exact retained live app-ready marker witness");
  }
  const marker = validateTrainingMigrationSourceMarkerForHandoff(markerText, { liveAppSha, repositoryPath });
  const currentWitness = { ...marker, liveAppSha };
  if (JSON.stringify(Object.fromEntries(fields.map((field) => [field, currentWitness[field]])))
    !== JSON.stringify(Object.fromEntries(fields.map((field) => [field, witness[field]])))) {
    reject("The current app-ready marker differs from successful Training pre-maintenance evidence");
  }
  return marker;
}

export function renderSchemaDeployTransition(markerText, state) {
  const marker = validateSchemaDeployHandoffMarker(markerText);
  if (!V3_STATES.has(state)) reject("transition is not a schema-deploy handoff state");
  return serializeSchemaDeployHandoff({ ...marker, state });
}

function git(repo, args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function objectId(repo, sha, objectPath) {
  try {
    return git(repo, ["rev-parse", `${sha}:${objectPath}`]);
  } catch {
    reject(`required object ${objectPath} is absent at ${sha}`);
  }
}

function regularFileBlobId(repo, sha, objectPath, optional = false) {
  let listing;
  try {
    listing = git(repo, ["ls-tree", "-z", sha, "--", objectPath]);
  } catch {
    reject(`Git tree lookup failed for ${objectPath}`);
  }
  if (!listing) {
    if (optional) return null;
    reject(`required file ${objectPath} is absent at ${sha}`);
  }
  const [entry, rawListedPath] = listing.split("\t");
  const listedPath = rawListedPath?.replace(/\0$/, "");
  const match = /^100644 blob ([a-f0-9]{40})$/.exec(entry ?? "");
  if (!match || listedPath !== objectPath) reject(`required file ${objectPath} is not a regular non-executable blob at ${sha}`);
  return match[1];
}

function criticalTreeCompatibilityId(repo, sha, tree, excludedPaths = []) {
  let raw;
  try {
    raw = execFileSync("git", ["ls-tree", "-r", "-z", "--full-tree", sha, "--", tree], { cwd: repo });
  } catch {
    reject(`critical tree lookup failed for ${tree}`);
  }
  const excluded = new Set(excludedPaths);
  const entries = raw.toString("utf8").split("\0").filter(Boolean).filter((entry) => {
    const tab = entry.indexOf("\t");
    return tab < 0 || !excluded.has(entry.slice(tab + 1));
  });
  // This is a deterministic tree-content witness with only exact, separately
  // blob-pinned image paths omitted. All remaining files stay byte-for-byte bound.
  return createHash("sha1").update(`bodycast-critical-tree-v1:${tree}\0${entries.join("\0")}`).digest("hex");
}

function assertDynamicWorkoutOriginContract(repo, originSha) {
  const manifest = DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST;
  const expectedDirectories = [...manifest.requiredAppliedMigrations, ...manifest.migrations].map(({ name }) => name).sort();
  let directories;
  try {
    directories = git(repo, ["ls-tree", "-d", "--name-only", `${originSha}:prisma/migrations`]).split("\n").filter(Boolean).sort();
  } catch {
    reject("programless-workout migration origin does not contain its reviewed Prisma migration tree");
  }
  if (JSON.stringify(directories) !== JSON.stringify(expectedDirectories)) {
    reject("programless-workout migration origin does not match the exact reviewed migration directory set");
  }
  for (const migration of [...manifest.requiredAppliedMigrations, ...manifest.migrations]) {
    let bytes;
    try { bytes = execFileSync("git", ["cat-file", "blob", `${originSha}:prisma/migrations/${migration.name}/migration.sql`], { cwd: repo }); }
    catch { reject(`programless-workout migration ${migration.name} is unavailable at the migration origin`); }
    if (sha256(bytes) !== migration.sha256) reject(`programless-workout migration ${migration.name} differs from its reviewed checksum`);
  }
  try {
    const contract = readProductionAppCapabilitiesAtSha({ repositoryPath: repo, releaseSha: originSha });
    if (!contract.capabilities.includes(PROGRAMLESS_STRENGTH_SESSIONS_CAPABILITY)) {
      reject("programless-workout migration origin app is not certified for nullable program relations");
    }
  } catch (error) {
    if (String(error?.message ?? "").startsWith("Schema deploy handoff blocked:")) throw error;
    reject("programless-workout migration origin app capability contract is absent or invalid");
  }
}

function assertAuthMultiuserOriginContract(repo, originSha) {
  const migrations = [...AUTH_MULTIUSER_MANIFEST.requiredAppliedMigrations, ...AUTH_MULTIUSER_MANIFEST.migrations];
  const expectedDirectories = migrations.map(({ name }) => name).sort();
  let directories;
  try {
    directories = git(repo, ["ls-tree", "-d", "--name-only", `${originSha}:prisma/migrations`]).split("\n").filter(Boolean).sort();
  } catch {
    reject("Auth migration origin does not contain its reviewed Prisma migration tree");
  }
  if (JSON.stringify(directories) !== JSON.stringify(expectedDirectories)) {
    reject("Auth migration origin does not match the exact reviewed migration directory set");
  }
  for (const migration of migrations) {
    let bytes;
    try { bytes = execFileSync("git", ["cat-file", "blob", `${originSha}:prisma/migrations/${migration.name}/migration.sql`], { cwd: repo }); }
    catch { reject(`Auth migration ${migration.name} is unavailable at the migration origin`); }
    if (sha256(bytes) !== migration.sha256) reject(`Auth migration ${migration.name} differs from its reviewed checksum`);
  }
}

function assertTrainingMutationOriginContract(repo, originSha) {
  const manifest = TRAINING_MUTATION_LEDGER_MANIFEST;
  const migrations = [...manifest.requiredAppliedMigrations, ...manifest.migrations];
  const expectedDirectories = migrations.map(({ name }) => name).sort();
  let directories;
  try {
    directories = git(repo, ["ls-tree", "-d", "--name-only", `${originSha}:prisma/migrations`]).split("\n").filter(Boolean).sort();
  } catch {
    reject("Training migration origin does not contain its reviewed Prisma migration tree");
  }
  if (JSON.stringify(directories) !== JSON.stringify(expectedDirectories)) {
    reject("Training migration origin does not match the exact 65-predecessor-plus-nine migration directory set");
  }
  for (const migration of migrations) {
    let bytes;
    try { bytes = execFileSync("git", ["cat-file", "blob", `${originSha}:prisma/migrations/${migration.name}/migration.sql`], { cwd: repo }); }
    catch { reject(`Training migration ${migration.name} is unavailable at the migration origin`); }
    if (sha256(bytes) !== migration.sha256) reject(`Training migration ${migration.name} differs from its reviewed checksum`);
  }
}

export function readGitCompatibility(repo, deploySha, migrationOriginSha = SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA, manifestId = null) {
  if (!SHA.test(deploySha)) reject("deploy candidate SHA is malformed");
  const origin = migrationOriginSha;
  const authMultiuserRelease = manifestId === AUTH_MULTIUSER_MANIFEST_ID;
  const dynamicWorkoutRelease = manifestId === DYNAMIC_WORKOUT_MANIFEST_ID;
  const trainingRelease = manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID;
  const trainingSessionContextRelease = manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID;
  try {
    git(repo, ["cat-file", "-e", `${origin}^{commit}`]);
    git(repo, ["cat-file", "-e", `${deploySha}^{commit}`]);
  } catch {
    reject("migration origin or deploy candidate commit is unavailable");
  }
  if (authMultiuserRelease) assertAuthMultiuserOriginContract(repo, origin);
  if (dynamicWorkoutRelease) assertDynamicWorkoutOriginContract(repo, origin);
  if (trainingRelease) assertTrainingMutationOriginContract(repo, origin);
  let isAncestor = false;
  try {
    git(repo, ["merge-base", "--is-ancestor", origin, deploySha]);
    isAncestor = true;
  } catch {
    isAncestor = false;
  }
  const changedPaths = git(repo, ["diff", "--name-only", "--no-renames", origin, deploySha])
    .split("\n").filter(Boolean).filter((objectPath) => {
      if (migrationOriginSha !== V4_REPUBLICATION_MIGRATION_ORIGIN_SHA || objectPath !== V4_RETIRED_WORKFLOW_PATH) return true;
      try {
        execFileSync("git", ["cat-file", "-e", `${deploySha}:${objectPath}`], { cwd: repo, stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    });
  const contentBoundPaths = trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CONTENT_BOUND_PATHS
    : authMultiuserRelease || migrationOriginSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
      || dynamicWorkoutRelease ? Object.freeze({}) : CONTENT_BOUND_PATHS;
  const excludedCriticalPaths = trainingSessionContextRelease
    ? changedPaths.filter((objectPath) => Object.hasOwn(contentBoundPaths, objectPath)) : [];
  const criticalObjects = {};
  const criticalTrees = dynamicWorkoutRelease ? DYNAMIC_WORKOUT_CRITICAL_TREES
    : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_TREES
    : CRITICAL_TREES;
  const criticalFiles = dynamicWorkoutRelease ? DYNAMIC_WORKOUT_CRITICAL_FILES
    : trainingSessionContextRelease ? TRAINING_SESSION_CONTEXT_CRITICAL_FILES
    : CRITICAL_FILES;
  for (const objectPath of [...criticalTrees, ...criticalFiles]) {
    const filteredTree = trainingSessionContextRelease && TRAINING_SESSION_CONTEXT_CRITICAL_TREES.includes(objectPath);
    const deployId = filteredTree
      ? criticalTreeCompatibilityId(repo, deploySha, objectPath, excludedCriticalPaths)
      : objectId(repo, deploySha, objectPath);
    const originId = filteredTree
      ? criticalTreeCompatibilityId(repo, origin, objectPath, excludedCriticalPaths)
      : objectId(repo, origin, objectPath);
    if (!authMultiuserRelease && migrationOriginSha !== V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
      && originId !== deployId) reject(`${objectPath} differs from the migration origin`);
    criticalObjects[objectPath] = deployId;
  }
  const changedPathObjects = {};
  for (const objectPath of changedPaths.filter((changed) => Object.hasOwn(contentBoundPaths, changed))) {
    changedPathObjects[objectPath] = {
      migrationOriginBlob: regularFileBlobId(repo, origin, objectPath, true),
      deployBlob: regularFileBlobId(repo, deploySha, objectPath, true),
    };
  }
  return { changedPaths, changedPathObjects, isAncestor, criticalObjects };
}

function readCompatibilityForMarker(repo, marker, deploySha) {
  if (servingTrainingMarkerAdmitsLaterRelease(marker, deploySha) || (marker.schemaVersion === 3
    && (marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID || marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID)
    && (marker.state === "app-ready" || marker.state === "schema-applied"))) {
    // App-only deployment proves compatibility against the live database schema
    // and candidate health. It must not depend on retaining a completed
    // migration's old Git origin or freezing src/public across later app releases.
    return {
      changedPaths: [],
      changedPathObjects: {},
      isAncestor: true,
      criticalObjects: { prisma: objectId(repo, deploySha, "prisma") },
    };
  }
  if (marker.schemaVersion === 2 && authMultiuserSourceMarkerMatches(marker)) {
    return readGitCompatibility(repo, deploySha, marker.releaseSha, AUTH_MULTIUSER_MANIFEST_ID);
  }
  if (marker.schemaVersion === 3 && marker.manifestId === AUTH_MULTIUSER_MANIFEST_ID
    && admittedV3Marker(marker)) {
    return readGitCompatibility(repo, deploySha, marker.migrationOriginSha, AUTH_MULTIUSER_MANIFEST_ID);
  }
  if (marker.schemaVersion === 2 && marker.manifestId === DYNAMIC_WORKOUT_MANIFEST_ID) {
    assertDynamicWorkoutOriginContract(repo, marker.releaseSha);
    return readGitCompatibility(repo, deploySha, marker.releaseSha, DYNAMIC_WORKOUT_MANIFEST_ID);
  }
  if (marker.schemaVersion === 3 && marker.manifestId === DYNAMIC_WORKOUT_MANIFEST_ID
    && admittedV3Marker(marker)) {
    assertDynamicWorkoutOriginContract(repo, marker.migrationOriginSha);
    return readGitCompatibility(repo, deploySha, marker.migrationOriginSha, DYNAMIC_WORKOUT_MANIFEST_ID);
  }
  if (marker.schemaVersion === 2 && marker.manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID
    && trainingMutationSourceMarkerMatches(marker)) {
    return readGitCompatibility(repo, deploySha, marker.releaseSha, TRAINING_MUTATION_LEDGER_MANIFEST_ID);
  }
  if (marker.schemaVersion === 3 && marker.manifestId === TRAINING_MUTATION_LEDGER_MANIFEST_ID
    && admittedV3Marker(marker)) {
    return readGitCompatibility(repo, deploySha, marker.migrationOriginSha, TRAINING_MUTATION_LEDGER_MANIFEST_ID);
  }
  if (marker.schemaVersion === 2 && marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID
    && trainingSessionContextSourceMarkerMatches(marker, { allowAppReady: marker.releaseSha !== deploySha })) {
    return readGitCompatibility(repo, deploySha, marker.releaseSha, TRAINING_SESSION_CONTEXT_MANIFEST_ID);
  }
  if (marker.schemaVersion === 3 && marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID
    && admittedV3Marker(marker)) {
    return readGitCompatibility(repo, deploySha, marker.migrationOriginSha, TRAINING_SESSION_CONTEXT_MANIFEST_ID);
  }
  if (marker.schemaVersion === 2 && v4SourceMarkerMatches(marker)) {
    return readGitCompatibility(repo, deploySha, V4_REPUBLICATION_MIGRATION_ORIGIN_SHA);
  }
  if (marker.schemaVersion === 3 && marker.migrationOriginSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
    && admittedV3Marker(marker)) {
    return readGitCompatibility(repo, deploySha, V4_REPUBLICATION_MIGRATION_ORIGIN_SHA);
  }
  return readGitCompatibility(repo, deploySha);
}

async function fsyncDirectory(directory) {
  const handle = await open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function applySchemaDeployHandoff({ markerPath, deploySha, repo, beforeRename }) {
  const directory = path.dirname(path.resolve(markerPath));
  const details = await lstat(markerPath);
  if (!details.isFile() || details.isSymbolicLink()) reject("marker path is not a regular file");
  const current = parseSchemaDeployMarker(await readFile(markerPath));
  const exactMigrationMarker = current.marker.schemaVersion === 2
    && current.marker.manifestId === V4_REPUBLICATION_MANIFEST_ID
    && current.marker.releaseSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
    && current.marker.releaseSha === deploySha && current.marker.state === "schema-applied";
  const exactTrainingSessionContextMarker = current.marker.schemaVersion === 2
    && current.marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID
    && current.marker.releaseSha === deploySha && current.marker.state === "schema-applied";
  const compatibility = exactMigrationMarker
    ? (provenanceMatches(current.marker, V4_REPUBLICATION_HANDOFF_PROVENANCE) ? {} : reject("exact V4 migration marker provenance is invalid"))
    : exactTrainingSessionContextMarker
      ? (trainingSessionContextSourceMarkerMatches(current.marker) ? {} : reject("exact training session-context migration marker provenance is invalid"))
      : readCompatibilityForMarker(repo, current.marker, deploySha);
  const plan = evaluateSchemaDeployHandoff({ markerText: current.bytes, deploySha, ...compatibility });
  if (plan.action !== "write") return plan;
  const lockPath = `${markerPath}.lock`;
  const lock = await open(lockPath, "wx", 0o600).catch((error) => {
    if (error?.code === "EEXIST") reject("another schema deploy handoff is already active or interrupted");
    throw error;
  });
  const temporary = path.join(directory, `.marker.handoff.${process.pid}`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(plan.bytes);
      await handle.sync();
    } finally { await handle.close(); }
    if (beforeRename) await beforeRename();
    const latest = parseSchemaDeployMarker(await readFile(markerPath));
    if (latest.digest !== plan.sourceDigest) reject("marker changed during compatibility handoff");
    await rename(temporary, markerPath);
    await fsyncDirectory(directory);
    return { ...plan, digest: sha256(plan.bytes) };
  } finally {
    await unlink(temporary).catch(() => {});
    await lock.close();
    await unlink(lockPath).catch(() => {});
  }
}

async function main() {
  const [mode, markerPath, second, third, ...remaining] = process.argv.slice(2);
  if (mode === "--check" || mode === "--apply") {
    const deploySha = second;
    const repo = third || process.cwd();
    if (mode === "--check") {
      const markerText = await readFile(markerPath);
      const marker = parseSchemaDeployMarker(markerText).marker;
      const exactMigrationMarker = marker.schemaVersion === 2
        && marker.manifestId === V4_REPUBLICATION_MANIFEST_ID
        && marker.releaseSha === V4_REPUBLICATION_MIGRATION_ORIGIN_SHA
        && marker.releaseSha === deploySha && marker.state === "schema-applied";
      const exactTrainingSessionContextMarker = marker.schemaVersion === 2
        && marker.manifestId === TRAINING_SESSION_CONTEXT_MANIFEST_ID
        && marker.releaseSha === deploySha && marker.state === "schema-applied";
      const compatibility = exactMigrationMarker
        ? (provenanceMatches(marker, V4_REPUBLICATION_HANDOFF_PROVENANCE) ? {} : reject("exact V4 migration marker provenance is invalid"))
        : exactTrainingSessionContextMarker
          ? (trainingSessionContextSourceMarkerMatches(marker) ? {} : reject("exact training session-context migration marker provenance is invalid"))
          : readCompatibilityForMarker(repo, marker, deploySha);
      evaluateSchemaDeployHandoff({ markerText, deploySha, ...compatibility });
      return;
    }
    await applySchemaDeployHandoff({ markerPath, deploySha, repo });
    return;
  }
  if (mode === "--render-transition") {
    process.stdout.write(renderSchemaDeployTransition(await readFile(markerPath), second));
    return;
  }
  if (mode === "--validate-marker") {
    validateSchemaDeployHandoffMarker(await readFile(markerPath));
    return;
  }
  if (mode === "--validate-training-capture-marker") {
    const [preflightResultPath, expectedReleaseSha, liveAppSha, repo] = [second, third, ...remaining];
    if (![markerPath, preflightResultPath, expectedReleaseSha, liveAppSha, repo].every(Boolean)) {
      reject("usage: --validate-training-capture-marker <marker> <preflight-result> <release-sha> <live-app-sha> <repository>");
    }
    const preflightResult = JSON.parse(await readFile(preflightResultPath, "utf8"));
    validateTrainingCaptureMarkerWitness({
      markerText: await readFile(markerPath, "utf8"), preflightResult, expectedReleaseSha, liveAppSha, repositoryPath: repo,
    });
    return;
  }
  reject(`unknown mode ${mode ?? ""}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
