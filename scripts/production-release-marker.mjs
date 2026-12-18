import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { PRODUCTION_MIGRATION_MANIFESTS } from "./production-migration-manifests.mjs";

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const RUN_ID = /^[1-9][0-9]*$/;
const MARKER_NAME = "marker";
export const GLOSSARY_IMPORT_MIGRATION_ORIGIN_SHA = "213752fe3e09aed75a5d67b8d9eb23622eeb1302";
const STATES = new Set([
  "ddl-starting", "ddl-started", "schema-applied", "app-ready", "v4-ready",
  "database-restored", "rollback-app-ready",
]);

export function parseProductionReleaseMarker(text) {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 4096) throw new Error("release marker is missing or oversized");
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length === 4 && lines[0] === "schemaVersion=1") {
    const [manifestId, releaseSha, state] = lines.slice(1).map((line, index) => {
      const key = ["manifestId", "releaseSha", "state"][index] + "=";
      if (!line.startsWith(key)) throw new Error("legacy release marker fields are not canonical");
      return line.slice(key.length);
    });
    if (manifestId !== "active-energy-unified-v2" || !SHA.test(releaseSha)
      || !new Set(["ddl-started", "schema-applied", "app-ready", "v4-ready", "database-restored", "rollback-app-ready"]).has(state)) {
      throw new Error("legacy release marker values are invalid");
    }
    return Object.freeze({ schemaVersion: 1, manifestId, releaseSha, state, workflowRunId: null,
      workflowRunAttempt: null, authorizationId: null, lineageDigest: null, spawnState: null });
  }
  const keys = ["schemaVersion", "manifestId", "releaseSha", "state", "workflowRunId", "workflowRunAttempt",
    "authorizationId", "lineageDigest", "spawnState"];
  if (lines.length !== keys.length || lines[0] !== "schemaVersion=2") throw new Error("release marker schema is unsupported");
  const values = {};
  for (let i = 1; i < keys.length; i += 1) {
    const prefix = `${keys[i]}=`;
    if (!lines[i].startsWith(prefix)) throw new Error("release marker fields are not canonical");
    values[keys[i]] = lines[i].slice(prefix.length);
  }
  const marker = {
    schemaVersion: 2,
    manifestId: values.manifestId,
    releaseSha: values.releaseSha,
    state: values.state,
    workflowRunId: values.workflowRunId,
    workflowRunAttempt: Number(values.workflowRunAttempt),
    authorizationId: values.authorizationId,
    lineageDigest: values.lineageDigest,
    spawnState: values.spawnState,
  };
  if (!Object.hasOwn(PRODUCTION_MIGRATION_MANIFESTS, marker.manifestId)
    || PRODUCTION_MIGRATION_MANIFESTS[marker.manifestId].ciOnly === true
    || !SHA.test(marker.releaseSha) || !STATES.has(marker.state)
    || !RUN_ID.test(marker.workflowRunId) || !Number.isSafeInteger(marker.workflowRunAttempt) || marker.workflowRunAttempt < 1
    || !/^[A-Za-z0-9-]{16,80}$/.test(marker.authorizationId) || !DIGEST.test(marker.lineageDigest)
    || !new Set(["not-started", "started"]).has(marker.spawnState)) {
    throw new Error("release marker values are invalid");
  }
  if (marker.state === "ddl-starting" && marker.spawnState !== "not-started") throw new Error("ddl-starting marker has an invalid spawn state");
  if (["ddl-started", "schema-applied", "app-ready", "v4-ready"].includes(marker.state) && marker.spawnState !== "started") {
    throw new Error("post-spawn marker lacks durable spawn acknowledgement");
  }
  return Object.freeze(marker);
}

function serializeMarker(marker) {
  const normalized = {
    schemaVersion: 2,
    manifestId: marker.manifestId ?? "active-energy-unified-v2",
    releaseSha: marker.releaseSha,
    state: marker.state,
    workflowRunId: String(marker.workflowRunId),
    workflowRunAttempt: Number(marker.workflowRunAttempt),
    authorizationId: String(marker.authorizationId),
    lineageDigest: marker.lineageDigest,
    spawnState: marker.spawnState,
  };
  if (!Object.hasOwn(PRODUCTION_MIGRATION_MANIFESTS, normalized.manifestId)
    || PRODUCTION_MIGRATION_MANIFESTS[normalized.manifestId].ciOnly === true
    || !SHA.test(normalized.releaseSha) || !STATES.has(normalized.state) || !RUN_ID.test(normalized.workflowRunId)
    || !Number.isSafeInteger(normalized.workflowRunAttempt) || normalized.workflowRunAttempt < 1
    || !/^[A-Za-z0-9-]{16,80}$/.test(normalized.authorizationId) || !DIGEST.test(normalized.lineageDigest)
    || !new Set(["not-started", "started"]).has(normalized.spawnState)) throw new Error("refusing malformed release marker values");
  const text = [
    "schemaVersion=2", `manifestId=${normalized.manifestId}`, `releaseSha=${normalized.releaseSha}`,
    `state=${normalized.state}`, `workflowRunId=${normalized.workflowRunId}`,
    `workflowRunAttempt=${normalized.workflowRunAttempt}`, `authorizationId=${normalized.authorizationId}`,
    `lineageDigest=${normalized.lineageDigest}`, `spawnState=${normalized.spawnState}`,
  ].join("\n") + "\n";
  parseProductionReleaseMarker(text);
  return text;
}

async function fsyncDirectory(directory) {
  const handle = await open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function readProductionReleaseMarker(markerPath) {
  const details = await lstat(markerPath).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
  if (!details) return null;
  if (!details.isFile() || details.isSymbolicLink()) throw new Error("release marker path is not a regular file");
  const bytes = await readFile(markerPath, "utf8");
  return { marker: parseProductionReleaseMarker(bytes), digest: createHash("sha256").update(bytes).digest("hex"), bytes };
}

function parseTrainingPredecessorMarker(text) {
  const source = String(text ?? "");
  if (Buffer.byteLength(source, "utf8") > 4096 || !source.endsWith("\n") || source.includes("\r")) {
    throw new Error("Training predecessor marker encoding is not canonical");
  }
  const lines = source.slice(0, -1).split("\n");
  const keys = ["schemaVersion", "manifestId", "migrationOriginSha", "deploySha", "state", "workflowRunId",
    "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState", "sourceMarkerDigest", "compatibilityDigest"];
  if (lines.length !== keys.length || lines[0] !== "schemaVersion=3") {
    throw new Error("Training predecessor marker schema is unsupported");
  }
  const values = {};
  for (let index = 1; index < keys.length; index += 1) {
    const prefix = `${keys[index]}=`;
    if (!lines[index].startsWith(prefix)) throw new Error("Training predecessor marker fields are not canonical");
    values[keys[index]] = lines[index].slice(prefix.length);
  }
  const marker = {
    schemaVersion: 3,
    manifestId: values.manifestId,
    migrationOriginSha: values.migrationOriginSha,
    deploySha: values.deploySha,
    state: values.state,
    workflowRunId: values.workflowRunId,
    workflowRunAttempt: Number(values.workflowRunAttempt),
    authorizationId: values.authorizationId,
    lineageDigest: values.lineageDigest,
    spawnState: values.spawnState,
    sourceMarkerDigest: values.sourceMarkerDigest,
    compatibilityDigest: values.compatibilityDigest,
  };
  if (!new Set(["auth-multiuser-v1", "training-session-context-v1"]).has(marker.manifestId)
    || !SHA.test(marker.migrationOriginSha)
    || !SHA.test(marker.deploySha) || marker.state !== "app-ready" || !RUN_ID.test(marker.workflowRunId)
    || !Number.isSafeInteger(marker.workflowRunAttempt) || marker.workflowRunAttempt < 1
    || !/^[A-Za-z0-9-]{16,80}$/.test(marker.authorizationId) || !DIGEST.test(marker.lineageDigest)
    || marker.spawnState !== "started" || !DIGEST.test(marker.sourceMarkerDigest) || !DIGEST.test(marker.compatibilityDigest)) {
    throw new Error("Training predecessor marker values are invalid");
  }
  return Object.freeze(marker);
}

export async function readTrainingPredecessorMarker(markerPath) {
  const details = await lstat(markerPath).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
  if (!details) return null;
  if (!details.isFile() || details.isSymbolicLink()) throw new Error("Training predecessor marker path is not a regular file");
  const bytes = await readFile(markerPath, "utf8");
  return { marker: parseTrainingPredecessorMarker(bytes), digest: createHash("sha256").update(bytes).digest("hex"), bytes };
}

export async function readAuthPredecessorMarker(markerPath) {
  const result = await readTrainingPredecessorMarker(markerPath);
  if (result && result.marker.manifestId !== "auth-multiuser-v1") throw new Error("Auth predecessor marker values are invalid");
  return result;
}

function assertTrainingPredecessorMarker(existing, expectedPriorDigest, expected, releaseSha) {
  const marker = existing?.marker;
  const markerKeys = ["schemaVersion", "manifestId", "migrationOriginSha", "deploySha", "state", "workflowRunId",
    "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState", "sourceMarkerDigest", "compatibilityDigest"];
  if (!existing || existing.digest !== expectedPriorDigest || marker?.schemaVersion !== 3
    || !new Set(["auth-multiuser-v1", "training-session-context-v1"]).has(marker.manifestId)
    || marker.manifestId !== expected.manifestId || !SHA.test(String(marker.migrationOriginSha ?? ""))
    || marker.state !== "app-ready" || marker.deploySha !== expected.liveAppSha || expected.liveAppSha !== expected.deploySha
    || !/^[a-f0-9]{40}$/.test(String(releaseSha ?? ""))
    || markerKeys.some((key) => marker[key] !== expected[key])) {
    throw new Error("Training predecessor marker lineage changed before Training DDL handoff");
  }
}

export function validateGlossaryMigrationSourceMarker(text) {
  const parsed = parseProductionReleaseMarker(text);
  if (parsed.schemaVersion !== 2 || parsed.manifestId !== "glossary-import-v1"
    || parsed.releaseSha !== GLOSSARY_IMPORT_MIGRATION_ORIGIN_SHA || parsed.state !== "schema-applied") {
    throw new Error("glossary migration predecessor marker is not the exact applied import origin");
  }
  return Object.freeze({ ...parsed, digest: createHash("sha256").update(text).digest("hex") });
}

function assertGlossaryMigrationPredecessor(existing, expectedDigest, expected, releaseSha) {
  const parsed = existing ? validateGlossaryMigrationSourceMarker(existing.bytes) : null;
  const fields = ["schemaVersion", "manifestId", "releaseSha", "state", "workflowRunId", "workflowRunAttempt",
    "authorizationId", "lineageDigest", "spawnState", "digest"];
  if (!existing || existing.digest !== expectedDigest || !parsed
    || fields.some((key) => parsed[key] !== expected?.[key]) || expected?.digest !== expectedDigest
    || !SHA.test(String(releaseSha ?? ""))) {
    throw new Error("glossary migration predecessor marker changed before DDL handoff");
  }
}

async function preserveGlossaryPredecessor(directory, existing) {
  const predecessorDirectory = path.join(directory, "predecessors");
  await mkdir(predecessorDirectory, { mode: 0o700, recursive: true });
  const directoryDetails = await lstat(predecessorDirectory);
  if (!directoryDetails.isDirectory() || directoryDetails.isSymbolicLink() || (directoryDetails.mode & 0o077) !== 0) {
    throw new Error("glossary predecessor archive directory is not private and canonical");
  }
  const target = path.join(predecessorDirectory, `${existing.digest}.marker`);
  const targetDetails = await lstat(target).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
  if (targetDetails && (!targetDetails.isFile() || targetDetails.isSymbolicLink())) {
    throw new Error("preserved glossary predecessor marker is not a regular file");
  }
  const previous = targetDetails ? await readFile(target, "utf8") : null;
  if (previous !== null) {
    if (createHash("sha256").update(previous).digest("hex") !== existing.digest || previous !== existing.bytes) {
      throw new Error("preserved glossary predecessor marker digest collision or content mismatch");
    }
    return;
  }
  const temporary = path.join(predecessorDirectory, `.predecessor.${process.pid}.${randomUUID()}`);
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(existing.bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
  try { await link(temporary, target); } finally { await unlink(temporary).catch(() => {}); }
  await fsyncDirectory(predecessorDirectory);
}

export async function writeDdlStartingMarker({ markerDirectory, releaseSha, manifestId = "active-energy-unified-v2", workflowRunId, workflowRunAttempt,
  authorizationId, lineageDigest, expectedPriorDigest = null, expectedPriorMarker = null, expectedPriorMode = null }) {
  const directory = path.resolve(markerDirectory);
  const details = await lstat(directory).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
  if (!details || !details.isDirectory() || details.isSymbolicLink()) throw new Error("durable release marker directory is unavailable or unsafe");
  const markerPath = path.join(directory, MARKER_NAME);
  const lockPath = `${markerPath}.lock`;
  const lock = await open(lockPath, "wx", 0o600).catch((error) => {
    if (error?.code === "EEXIST") throw new Error("another DDL marker handoff is already active or interrupted");
    throw error;
  });
  try {
    if (expectedPriorMode !== null && !new Set([
      "app-ready-to-training-session-context", "glossary-schema-applied-to-training-session-context",
    ]).has(expectedPriorMode)) {
      throw new Error("unsupported production marker predecessor transition");
    }
    if (expectedPriorMode === "app-ready-to-training-session-context"
      && (manifestId !== "training-session-context-v1" || expectedPriorDigest === null || !expectedPriorMarker)) {
      throw new Error("App-ready predecessor transition is restricted to the reviewed Training session-context manifest");
    }
    if (expectedPriorMode === "glossary-schema-applied-to-training-session-context"
      && (manifestId !== "training-session-context-v1" || expectedPriorDigest === null || !expectedPriorMarker)) {
      throw new Error("Glossary predecessor transition is restricted to the reviewed Training session-context manifest");
    }
    const existing = expectedPriorMode === "app-ready-to-training-session-context"
      ? await readTrainingPredecessorMarker(markerPath)
      : await readProductionReleaseMarker(markerPath);
    if (expectedPriorDigest !== null && expectedPriorMode === "app-ready-to-training-session-context") {
      assertTrainingPredecessorMarker(existing, expectedPriorDigest, expectedPriorMarker, releaseSha);
    } else if (expectedPriorMode === "glossary-schema-applied-to-training-session-context") {
      assertGlossaryMigrationPredecessor(existing, expectedPriorDigest, expectedPriorMarker, releaseSha);
      await preserveGlossaryPredecessor(directory, existing);
    } else if (expectedPriorDigest !== null) throw new Error("unsupported production marker predecessor transition");
    const marker = { manifestId, releaseSha, state: "ddl-starting", workflowRunId, workflowRunAttempt, authorizationId, lineageDigest, spawnState: "not-started" };
    const bytes = serializeMarker(marker);
    const temporary = path.join(directory, `.marker.new.${process.pid}.${randomUUID()}`);
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
    try {
      if (expectedPriorDigest === null) await link(temporary, markerPath);
      else {
        const latest = expectedPriorMode === "app-ready-to-training-session-context"
          ? await readTrainingPredecessorMarker(markerPath) : await readProductionReleaseMarker(markerPath);
        if (expectedPriorMode === "app-ready-to-training-session-context") {
          assertTrainingPredecessorMarker(latest, expectedPriorDigest, expectedPriorMarker, releaseSha);
        } else {
          assertGlossaryMigrationPredecessor(latest, expectedPriorDigest, expectedPriorMarker, releaseSha);
        }
        if (!latest || latest.digest !== expectedPriorDigest) throw new Error("release marker changed during DDL handoff");
        await rename(temporary, markerPath);
      }
      await fsyncDirectory(directory);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return { marker, digest: createHash("sha256").update(bytes).digest("hex"), markerPath };
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => {});
  }
}

export async function acknowledgePrismaSpawn({ markerPath, expectedDigest }) {
  const lockPath = `${markerPath}.lock`;
  const lock = await open(lockPath, "wx", 0o600).catch((error) => {
    if (error?.code === "EEXIST") throw new Error("another release-marker transition is already active or interrupted");
    throw error;
  });
  try {
    const current = await readProductionReleaseMarker(markerPath);
    if (!current || current.digest !== expectedDigest || current.marker.state !== "ddl-starting"
      || current.marker.spawnState !== "not-started") throw new Error("durable pre-spawn marker changed before spawn acknowledgement");
    const marker = { ...current.marker, state: "ddl-started", spawnState: "started" };
    const bytes = serializeMarker(marker);
    const temporary = `${markerPath}.new.${process.pid}.${randomUUID()}`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
    try {
      const latest = await readProductionReleaseMarker(markerPath);
      if (!latest || latest.digest !== expectedDigest) throw new Error("release marker changed while acknowledging Prisma spawn");
      await rename(temporary, markerPath);
      await fsyncDirectory(path.dirname(markerPath));
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return { marker, digest: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => {});
  }
}

export function releaseMarkerDigest(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
