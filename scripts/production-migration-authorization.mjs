import { createHash, createPrivateKey, sign, verify } from "node:crypto";
import { canonicalJson } from "./production-migration-manifests.mjs";
import { assertPinnedOwnerId } from "./github-owner-identity.mjs";

export const AUTHORIZATION_MAX_AGE_MS = 60 * 60 * 1000;
export const AUTHORIZATION_MAX_FUTURE_SKEW_MS = 60 * 1000;
export const INBODY_ONLINE_EXPANSION_MODE = "online-expansion";
export const INBODY_ONLINE_EXPANSION_MANIFEST = "training-session-context-v1";
// Single reviewed source for the online-expansion pending set (sorted). Every
// online-mode check reads this list; add a new additive migration here only.
// 20261206120000_store_inbody_report_data is already in completed production
// history (prod 2026-12-10: pending = these two), so it is no longer pending.
export const INBODY_ONLINE_EXPANSION_MIGRATIONS = Object.freeze([
  "20261209120000_allow_inbody_bridged_unknown_intervals",
  "20261209130000_training_refresh_daily_recalculation_date",
]);
export const INBODY_ONLINE_EXPANSION_MIGRATION = INBODY_ONLINE_EXPANSION_MIGRATIONS[0];
export const INBODY_ONLINE_EXPANSION_LAST_MIGRATION = INBODY_ONLINE_EXPANSION_MIGRATIONS.at(-1);

// Applied history after the reviewed InBody prior migrations is only admissible when it is part of the reviewed set.
// 20261206120000_store_inbody_report_data is completed production history; the
// online expansion set starts after it.
export const INBODY_ONLINE_PRIOR_LAST_MIGRATION = "20261206120000_store_inbody_report_data";
export function isAppliedBeyondInBodyOnlineSet(name) {
  return name > INBODY_ONLINE_PRIOR_LAST_MIGRATION && !INBODY_ONLINE_EXPANSION_MIGRATIONS.includes(name);
}
export const REQUIRED_AUTHORIZATION_CLAIMS = Object.freeze([
  "repository", "workflowId", "workflowPath", "workflowRunId", "workflowRunAttempt", "actorId",
  "releaseSha", "currentMainSha", "manifestId", "pendingMigrationNames", "pendingSetDigest",
  "preflightRunId", "preflightRunAttempt", "preflightRunStartedAt", "preflightResultDigest", "backupArtifactId",
  "backupArtifactDigest", "backupSnapshotAt", "restoreResultDigest", "productionIdentityDigest",
  "writerDrainDigest", "writerTopologyDigest",
  "issuedAt", "expiresAt", "authorizationId", "nonce",
]);
export function canonicalSha256(value) {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function assertExactMigrationConfirmation({ confirmation, releaseSha, pendingMigrationNames, manifestId }) {
  // glossary-import-v1 is a data-only import: its pending migration set is empty by design, and the digest of that
  // empty set still binds the import to the exact release SHA. Any other empty set stays refused.
  const dataImportWithoutDdl = manifestId === "glossary-import-v1"
    && Array.isArray(pendingMigrationNames) && pendingMigrationNames.length === 0;
  if (!/^[a-f0-9]{40}$/.test(String(releaseSha ?? ""))
    || !Array.isArray(pendingMigrationNames)
    || (!dataImportWithoutDdl && pendingMigrationNames.length === 0)
    || pendingMigrationNames.some((name) => typeof name !== "string" || !/^\d{14}_[A-Za-z0-9_]+$/.test(name))) {
    reject("exact confirmation requires a full release SHA and a nonempty pending migration set.");
  }
  const pending = [...pendingMigrationNames].sort();
  if (new Set(pending).size !== pending.length
    || JSON.stringify(pending) !== JSON.stringify(pendingMigrationNames)) {
    reject("pending migration names must be unique and sorted before owner confirmation.");
  }
  const digest = canonicalSha256(pending);
  if (confirmation !== `MIGRATE_PRODUCTION:${releaseSha}:${digest}`) {
    reject("owner confirmation is not bound to the exact release SHA and pending migration set.");
  }
  return digest;
}

function reject(message) {
  throw new Error(`Migration authorization blocked: ${message}`);
}

export function assertSignedAuthorizationRequired({ envelope, confirmation }) {
  if (typeof envelope !== "string" || envelope.length === 0) {
    reject(confirmation === "migrate" ? "confirmation variable is not a signed authorization envelope." : "signed authorization envelope is required.");
  }
  return true;
}

function parseCanonicalEnvelope(serialized) {
  if (typeof serialized !== "string" || serialized.length === 0) reject("authorization envelope is missing.");
  let parsed;
  try { parsed = JSON.parse(serialized); } catch { reject("authorization envelope is malformed JSON."); }
  if (canonicalJson(parsed) !== serialized) reject("authorization envelope is not canonical JSON (duplicate keys or noncanonical bytes).");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) reject("authorization envelope must be an object.");
  return parsed;
}

function keyRecordFor(keyId, allowlist) {
  if (!allowlist || !Array.isArray(allowlist.keys)) reject("reviewed public-key allowlist is unavailable.");
  const matches = allowlist.keys.filter((entry) => entry?.keyId === keyId);
  if (matches.length !== 1) reject(matches.length ? "keyId is ambiguous in the public-key allowlist." : "keyId is unknown or revoked.");
  const record = matches[0];
  if (record.status !== "active") reject(`keyId ${keyId} is not active.`);
  return record;
}

function validateClaimsShape(claims) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) reject("signed claims are missing.");
  const keys = Object.keys(claims).sort();
  const required = [...REQUIRED_AUTHORIZATION_CLAIMS].sort();
  const claimSets = [
    required,
    [...required, "snapshotDataFingerprint"].sort(),
  ];
  if (Object.hasOwn(claims, "executionMode")) {
    if (claims.executionMode !== INBODY_ONLINE_EXPANSION_MODE
      || claims.manifestId !== INBODY_ONLINE_EXPANSION_MANIFEST
      || !Array.isArray(claims.pendingMigrationNames)
      || JSON.stringify(claims.pendingMigrationNames) !== JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS)) {
      reject("online-expansion mode is restricted to the exact InBody reportData migration.");
    }
    claimSets.push([...required, "executionMode"].sort());
  }
  if (claims.manifestId === "auth-multiuser-v1") {
    claimSets.push(
      [...required, "profileOneOwnershipBackfillAuthorized"].sort(),
      [...required, "profileOneOwnershipBackfillAuthorized", "snapshotDataFingerprint"].sort(),
    );
  }
  if (!claimSets.some((expected) => JSON.stringify(keys) === JSON.stringify(expected))) {
    reject("claim set is incomplete or contains unsupported claims.");
  }
  if (Object.hasOwn(claims, "snapshotDataFingerprint") && !/^[a-f0-9]{64}$/.test(String(claims.snapshotDataFingerprint))) {
    reject("snapshotDataFingerprint must be a lowercase SHA-256 digest.");
  }
  if ((claims.manifestId === "auth-multiuser-v1" && claims.profileOneOwnershipBackfillAuthorized !== true)
    || (claims.manifestId !== "auth-multiuser-v1" && Object.hasOwn(claims, "profileOneOwnershipBackfillAuthorized"))) {
    reject("Profile 1 ownership-backfill consent must be explicitly true only for the Auth manifest.");
  }
  for (const key of REQUIRED_AUTHORIZATION_CLAIMS) {
    const value = claims[key];
    if (value === null || value === undefined || value === "") reject(`required claim ${key} is empty.`);
  }
  if (!Array.isArray(claims.pendingMigrationNames)
    || claims.pendingMigrationNames.some((name) => typeof name !== "string" || !name)
    || [...claims.pendingMigrationNames].sort().join("\0") !== claims.pendingMigrationNames.join("\0")) {
    reject("pendingMigrationNames must be a sorted string array.");
  }
  for (const key of ["workflowRunAttempt", "preflightRunAttempt"]) {
    if (!Number.isSafeInteger(claims[key]) || claims[key] < 1) reject(`${key} must be a positive integer.`);
  }
  assertPinnedOwnerId(claims.actorId, "Signed migration actor ID");
  for (const key of ["workflowRunId", "preflightRunId", "backupArtifactId"]) {
    if (!/^[1-9][0-9]*$/.test(String(claims[key]))) reject(`${key} must be a positive numeric identifier.`);
  }
  for (const key of ["releaseSha", "currentMainSha"]) {
    if (!/^[a-f0-9]{40}$/.test(claims[key])) reject(`${key} must be a full lowercase commit SHA.`);
  }
  for (const key of ["pendingSetDigest", "preflightResultDigest", "backupArtifactDigest", "restoreResultDigest", "productionIdentityDigest", "writerDrainDigest", "writerTopologyDigest"]) {
    if (!/^[a-f0-9]{64}$/.test(claims[key])) reject(`${key} must be a lowercase SHA-256 digest.`);
  }
  for (const key of ["issuedAt", "expiresAt", "backupSnapshotAt", "preflightRunStartedAt"]) {
    if (typeof claims[key] !== "string" || !Number.isFinite(Date.parse(claims[key]))) reject(`${key} must be an ISO timestamp.`);
  }
  if (typeof claims.nonce !== "string" || !/^[0-9a-f-]{36}$/i.test(claims.nonce)) reject("nonce must be a UUID.");
  if (typeof claims.authorizationId !== "string" || claims.authorizationId.length < 16) reject("authorizationId must be a unique opaque identifier.");
}

function compareLiveClaims(claims, live, { requireTrustedActorId = true } = {}) {
  const fields = [
    "repository", "workflowId", "workflowPath", "workflowRunId", "workflowRunAttempt", "actorId", "releaseSha",
    "currentMainSha", "manifestId", "pendingMigrationNames", "pendingSetDigest", "preflightRunId",
    "preflightRunAttempt", "preflightRunStartedAt", "preflightResultDigest", "backupArtifactId", "backupArtifactDigest",
    "backupSnapshotAt", "restoreResultDigest", "productionIdentityDigest", "writerDrainDigest", "writerTopologyDigest",
    "snapshotDataFingerprint",
    "profileOneOwnershipBackfillAuthorized",
    "executionMode",
  ];
  for (const field of fields) {
    if (!(field in live)) continue;
    const actual = field === "pendingMigrationNames" ? JSON.stringify(live[field]) : String(live[field]);
    const signed = field === "pendingMigrationNames" ? JSON.stringify(claims[field]) : String(claims[field]);
    if (actual !== signed) reject(`live ${field} does not match the signed claim.`);
  }
  if (!live.currentMainSha || live.currentMainSha !== claims.releaseSha) reject("release SHA is not the current canonical main tip.");
  if (Object.hasOwn(live, "actorId")) {
    assertPinnedOwnerId(live.actorId, "Trusted migration workflow actor ID");
    if (String(live.actorId) !== String(claims.actorId)) reject("trusted current workflow actor does not match the signed owner claim.");
  } else if (requireTrustedActorId) {
    reject("trusted current workflow actor identity is unavailable.");
  }
  if (!Array.isArray(live.pendingMigrationNames)) reject("live full pending migration set is unavailable.");
  const livePending = [...live.pendingMigrationNames].sort();
  if (JSON.stringify(livePending) !== JSON.stringify(claims.pendingMigrationNames)) reject("live full pending migration set changed after authorization.");
  if (canonicalSha256(livePending) !== claims.pendingSetDigest) reject("live pending-set digest differs from the signed digest.");
  if (live.productionIdentityDigest && live.productionIdentityDigest !== claims.productionIdentityDigest) reject("live production database identity changed after preflight.");
  if (live.preflightResultDigest && live.preflightResultDigest !== claims.preflightResultDigest) reject("preflight report digest is not the verified artifact result.");
  if (live.restoreResultDigest && live.restoreResultDigest !== claims.restoreResultDigest) reject("restore verification digest is not the verified artifact result.");
}

export function createAuthorizationEnvelope(claims, { keyId, privateKeyPem, allowlist }) {
  validateClaimsShape(claims);
  const record = keyRecordFor(keyId, allowlist);
  if (!privateKeyPem) reject("signing private key is unavailable.");
  const key = createPrivateKey(privateKeyPem);
  const signature = sign(null, Buffer.from(canonicalJson(claims), "utf8"), key).toString("base64url");
  const envelope = { algorithm: "Ed25519", keyId, payload: claims, signature };
  const publicKey = record.publicKeyPem;
  if (!publicKey || !verify(null, Buffer.from(canonicalJson(claims), "utf8"), publicKey, Buffer.from(signature, "base64url"))) {
    reject("signing key does not match the accepted public key for keyId.");
  }
  return canonicalJson(envelope);
}

export function verifyAuthorizationEnvelope(serialized, { allowlist, live, now = Date.now(), requireTrustedActorId = true }) {
  const envelope = parseCanonicalEnvelope(serialized);
  if (JSON.stringify(Object.keys(envelope).sort()) !== JSON.stringify(["algorithm", "keyId", "payload", "signature"])) {
    reject("envelope fields are missing, duplicated, or unsupported.");
  }
  if (envelope.algorithm !== "Ed25519") reject("unsupported signature algorithm.");
  const key = keyRecordFor(envelope.keyId, allowlist);
  validateClaimsShape(envelope.payload);
  if (typeof envelope.signature !== "string" || !/^[A-Za-z0-9_-]+$/.test(envelope.signature)) reject("signature encoding is malformed or missing.");
  let signature;
  try { signature = Buffer.from(envelope.signature, "base64url"); } catch { reject("signature encoding is malformed."); }
  if (signature.length !== 64) reject("signature length is invalid.");
  if (!verify(null, Buffer.from(canonicalJson(envelope.payload), "utf8"), key.publicKeyPem, signature)) reject("signature is invalid.");

  const claims = envelope.payload;
  const issuedAt = Date.parse(claims.issuedAt);
  const expiresAt = Date.parse(claims.expiresAt);
  const snapshotAt = Date.parse(claims.backupSnapshotAt);
  const preflightRunStartedAt = Date.parse(claims.preflightRunStartedAt);
  if (issuedAt > now + AUTHORIZATION_MAX_FUTURE_SKEW_MS) reject("issuedAt is too far in the future.");
  if (expiresAt <= now) reject("authorization envelope has expired.");
  if (expiresAt <= issuedAt || expiresAt - issuedAt > AUTHORIZATION_MAX_AGE_MS) reject("authorization lifetime is invalid or exceeds 60 minutes.");
  if (snapshotAt > now + AUTHORIZATION_MAX_FUTURE_SKEW_MS) reject("backup snapshot timestamp is in the future.");
  if (preflightRunStartedAt > now + AUTHORIZATION_MAX_FUTURE_SKEW_MS || preflightRunStartedAt > issuedAt + AUTHORIZATION_MAX_FUTURE_SKEW_MS) {
    reject("preflight admission timestamp is from the future or after authorization issuance.");
  }
  if (now - snapshotAt > AUTHORIZATION_MAX_AGE_MS) reject("backup snapshot is older than 60 minutes at DDL time.");

  compareLiveClaims(claims, live ?? {}, { requireTrustedActorId });
  return { verified: true, keyId: envelope.keyId, authorizationId: claims.authorizationId, payload: claims };
}

// A cutback may occur after the forward migration authorization expires. This
// verifies the historical signature and provenance only; it is not a fresh
// authorization to mutate production. The separate owner-dispatched cutback
// workflow supplies current-main/actor/confirmation checks.
export function verifyHistoricalMigrationAuthorizationEnvelope(serialized, { allowlist, expected = {} }) {
  const envelope = parseCanonicalEnvelope(serialized);
  if (JSON.stringify(Object.keys(envelope).sort()) !== JSON.stringify(["algorithm", "keyId", "payload", "signature"])) {
    reject("historical envelope fields are missing, duplicated, or unsupported.");
  }
  if (envelope.algorithm !== "Ed25519") reject("historical envelope uses an unsupported signature algorithm.");
  const key = keyRecordFor(envelope.keyId, allowlist);
  validateClaimsShape(envelope.payload);
  if (typeof envelope.signature !== "string" || !/^[A-Za-z0-9_-]+$/.test(envelope.signature)) reject("historical signature encoding is malformed.");
  const signature = Buffer.from(envelope.signature, "base64url");
  if (signature.length !== 64 || !verify(null, Buffer.from(canonicalJson(envelope.payload), "utf8"), key.publicKeyPem, signature)) {
    reject("historical migration signature is invalid.");
  }
  const claims = envelope.payload;
  const issuedAt = Date.parse(claims.issuedAt);
  const expiresAt = Date.parse(claims.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || expiresAt <= issuedAt
    || expiresAt - issuedAt > AUTHORIZATION_MAX_AGE_MS || Date.parse(claims.backupSnapshotAt) > issuedAt
    || Date.parse(claims.preflightRunStartedAt) > issuedAt + AUTHORIZATION_MAX_FUTURE_SKEW_MS) {
    reject("historical migration authorization timestamps are invalid.");
  }
  assertPinnedOwnerId(claims.actorId, "Historical migration owner ID");
  if (claims.repository !== "krustallik/body-model" || claims.workflowPath !== ".github/workflows/production-migrate.yml"
    || claims.currentMainSha !== claims.releaseSha) reject("historical envelope is not from the reviewed owner migration workflow.");
  for (const [field, value] of Object.entries(expected)) {
    if (value !== undefined && String(claims[field]) !== String(value)) reject(`historical ${field} does not match the selected failed migration.`);
  }
  return { verified: true, keyId: envelope.keyId, authorizationId: claims.authorizationId, payload: claims };
}

export function createClaimsFromPreflight({
  repository, workflowId, workflowPath, workflowRunId, workflowRunAttempt, actorId, releaseSha, currentMainSha,
  manifestId, pendingMigrationNames, preflightRunId, preflightRunAttempt, preflightRunStartedAt, preflightResultDigest,
  backupArtifactId, backupArtifactDigest, backupSnapshotAt, restoreResultDigest, productionIdentityDigest,
  writerDrainDigest, writerTopologyDigest,
  issuedAt, expiresAt, authorizationId, nonce, snapshotDataFingerprint,
  profileOneOwnershipBackfillAuthorized = false, executionMode,
}) {
  const names = [...pendingMigrationNames].sort();
  const claims = {
    repository, workflowId, workflowPath, workflowRunId, workflowRunAttempt, actorId, releaseSha, currentMainSha,
    manifestId, pendingMigrationNames: names, pendingSetDigest: canonicalSha256(names), preflightRunId,
    preflightRunAttempt, preflightRunStartedAt, preflightResultDigest, backupArtifactId, backupArtifactDigest, backupSnapshotAt,
    restoreResultDigest, productionIdentityDigest, writerDrainDigest, writerTopologyDigest, issuedAt, expiresAt, authorizationId, nonce,
  };
  if (profileOneOwnershipBackfillAuthorized) claims.profileOneOwnershipBackfillAuthorized = true;
  if (snapshotDataFingerprint !== undefined) claims.snapshotDataFingerprint = snapshotDataFingerprint;
  if (executionMode !== undefined) claims.executionMode = executionMode;
  return claims;
}
