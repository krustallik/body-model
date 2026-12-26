import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  AUTH_MULTIUSER_MIGRATION_ORIGIN_SHA,
  SCHEMA_DEPLOY_HANDOFF_PROVENANCE, SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA,
  V4_REPUBLICATION_HANDOFF_PROVENANCE, V4_REPUBLICATION_MIGRATION_ORIGIN_SHA,
  applySchemaDeployHandoff, evaluateSchemaDeployHandoff, parseSchemaDeployMarker,
  compatibilityDigest,
  matchesPreDdlCaptureMarkerWitness,
  matchesPreDdlCaptureMarkerWitnessChain,
  readGitCompatibility, renderSchemaDeployTransition,
  validateAuthMarkerForTrainingMigrationHandoff,
  validateTrainingMigrationSourceMarkerForHandoff,
  validateTrainingCaptureMarkerWitness,
} from "../scripts/production-schema-deploy-handoff.mjs";
import {
  DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST,
  AUTH_MULTIUSER_MANIFEST,
  TRAINING_MUTATION_LEDGER_MANIFEST,
  TRAINING_SESSION_CONTEXT_MANIFEST,
} from "../scripts/production-migration-manifests.mjs";

const DEPLOY_SHA = "71c091cd712cd3862d2cebe2714963917c9b5ca2";
const V4_MIGRATION_SHA = V4_REPUBLICATION_MIGRATION_ORIGIN_SHA;
const DYNAMIC_WORKOUT_MIGRATION_ORIGIN_SHA = "263a4a9215db1963d07143f9c17b2f6936775a67";
const TRAINING_MIGRATION_SHA = "73f0e49aa2fbb4595f7acfc00d16f76bfa2e2da1";
const TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA = "78f0f9492b66dad875f5a8b5d90dec8f42f54443";
const TRAINING_APP_READY_SHA = "9a069165305ff32d5ef18d699c21e24e01cc7aa3";
const AUTH_MULTIUSER_MIGRATION_APP_SHA = "18e67d53856af1f4742bbe9626abbd005b70e8bf";
const provenance = SCHEMA_DEPLOY_HANDOFF_PROVENANCE;
const directories = [];

function currentTestSha() {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function ensureHandoffHistory() {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA, DEPLOY_SHA], { stdio: "ignore" });
  } catch {
    execFileSync("git", ["fetch", "--no-tags", "--depth=2", "origin", DEPLOY_SHA], { stdio: "ignore" });
  }
  try {
    execFileSync("git", ["cat-file", "-e", `${DYNAMIC_WORKOUT_MIGRATION_ORIGIN_SHA}^{commit}`], { stdio: "ignore" });
  } catch {
    execFileSync("git", ["fetch", "--no-tags", "--depth=2", "origin", DYNAMIC_WORKOUT_MIGRATION_ORIGIN_SHA], { stdio: "ignore" });
  }
}

function v4TestCandidateSha() {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function markerText(overrides = {}) {
  const marker = {
    releaseSha: SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA,
    state: "schema-applied",
    ...provenance,
    ...overrides,
  };
  return [
    "schemaVersion=2",
    `manifestId=${marker.manifestId}`,
    `releaseSha=${marker.releaseSha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    "",
  ].join("\n");
}

function v4MigrationMarkerText(overrides = {}) {
  const marker = {
    ...V4_REPUBLICATION_HANDOFF_PROVENANCE,
    releaseSha: V4_MIGRATION_SHA,
    state: "schema-applied",
    ...overrides,
  };
  return [
    "schemaVersion=2",
    `manifestId=${marker.manifestId}`,
    `releaseSha=${marker.releaseSha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    "",
  ].join("\n");
}

function v4AppReadyMarkerText(overrides = {}) {
  return markerText({
    ...V4_REPUBLICATION_HANDOFF_PROVENANCE,
    releaseSha: V4_REPUBLICATION_MIGRATION_ORIGIN_SHA,
    manifestId: "unified-v4-republication-v1",
    state: "app-ready",
    ...overrides,
  });
}

function dynamicWorkoutMarkerText(releaseSha, overrides = {}) {
  const marker = {
    manifestId: DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.id,
    releaseSha,
    state: "app-ready",
    workflowRunId: "40123456789",
    workflowRunAttempt: 2,
    authorizationId: "dynamic-release-authorization-01",
    lineageDigest: "a".repeat(64),
    spawnState: "started",
    ...overrides,
  };
  return [
    "schemaVersion=2",
    `manifestId=${marker.manifestId}`,
    `releaseSha=${marker.releaseSha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    "",
  ].join("\n");
}

function trainingMutationMarkerText(overrides = {}) {
  const marker = {
    manifestId: TRAINING_MUTATION_LEDGER_MANIFEST.id,
    releaseSha: TRAINING_MIGRATION_SHA,
    state: "schema-applied",
    workflowRunId: "40123456790",
    workflowRunAttempt: 1,
    authorizationId: "training-migration-authorization-01",
    lineageDigest: "b".repeat(64),
    spawnState: "started",
    ...overrides,
  };
  return [
    "schemaVersion=2",
    `manifestId=${marker.manifestId}`,
    `releaseSha=${marker.releaseSha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    "",
  ].join("\n");
}

function trainingSessionContextMarkerText(overrides = {}) {
  const marker = {
    manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id,
    releaseSha: TRAINING_MIGRATION_SHA,
    state: "schema-applied",
    workflowRunId: "40123456792",
    workflowRunAttempt: 1,
    authorizationId: "training-context-authorization",
    lineageDigest: "d".repeat(64),
    spawnState: "started",
    ...overrides,
  };
  return [
    "schemaVersion=2",
    `manifestId=${marker.manifestId}`,
    `releaseSha=${marker.releaseSha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    "",
  ].join("\n");
}

function trainingSessionContextV3MarkerText({ migrationOriginSha, deploySha, sourceMarkerDigest, compatibilityDigest = "c".repeat(64), state = "app-ready" }) {
  return [
    "schemaVersion=3",
    `manifestId=${TRAINING_SESSION_CONTEXT_MANIFEST.id}`,
    `migrationOriginSha=${migrationOriginSha}`,
    `deploySha=${deploySha}`,
    `state=${state}`,
    "workflowRunId=40123456792",
    "workflowRunAttempt=1",
    "authorizationId=training-context-authorization",
    `lineageDigest=${"d".repeat(64)}`,
    "spawnState=started",
    `sourceMarkerDigest=${sourceMarkerDigest}`,
    `compatibilityDigest=${compatibilityDigest}`,
    "",
  ].join("\n");
}

function authMultiuserMarkerText(overrides = {}) {
  const marker = {
    manifestId: AUTH_MULTIUSER_MANIFEST.id,
    releaseSha: AUTH_MULTIUSER_MIGRATION_APP_SHA,
    state: "app-ready",
    workflowRunId: "40123456791",
    workflowRunAttempt: 1,
    authorizationId: "auth-multiuser-migration-auth",
    lineageDigest: "c".repeat(64),
    spawnState: "started",
    ...overrides,
  };
  return [
    "schemaVersion=2",
    `manifestId=${marker.manifestId}`,
    `releaseSha=${marker.releaseSha}`,
    `state=${marker.state}`,
    `workflowRunId=${marker.workflowRunId}`,
    `workflowRunAttempt=${marker.workflowRunAttempt}`,
    `authorizationId=${marker.authorizationId}`,
    `lineageDigest=${marker.lineageDigest}`,
    `spawnState=${marker.spawnState}`,
    "",
  ].join("\n");
}

async function createDynamicWorkoutHandoffRepository() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-dynamic-handoff-"));
  directories.push(directory);
  const repository = path.join(directory, "repo");
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", "--shared", process.cwd(), repository]);
  // Use the exact commit whose migration tree is admitted by this manifest.
  // The test runner's HEAD may include later, unrelated migration releases.
  execFileSync("git", ["-C", repository, "checkout", "--quiet", "--detach", DYNAMIC_WORKOUT_MIGRATION_ORIGIN_SHA]);
  const originSha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  await writeFile(path.join(repository, "tests", "dynamic-release-compatibility.txt"), "non-runtime test evidence\n");
  execFileSync("git", ["-C", repository, "add", "tests/dynamic-release-compatibility.txt"]);
  execFileSync("git", ["-C", repository, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
    "commit", "--quiet", "-m", "compatible follow-up"]);
  const candidateSha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return { repository, originSha, candidateSha };
}

async function createTrainingMutationHandoffRepository({ file, contents }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-training-handoff-"));
  directories.push(directory);
  const repository = path.join(directory, "repo");
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", "--shared", process.cwd(), repository]);
  execFileSync("git", ["-C", repository, "checkout", "--quiet", "--detach", TRAINING_MIGRATION_SHA]);
  await writeFile(path.join(repository, file), contents);
  execFileSync("git", ["-C", repository, "add", file]);
  execFileSync("git", ["-C", repository, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
    "commit", "--quiet", "-m", "training handoff compatibility fixture"]);
  const candidateSha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return { repository, candidateSha };
}

async function createTrainingSessionContextHandoffRepository({ file, contents, changes, baseSha = TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-training-context-handoff-"));
  directories.push(directory);
  const repository = path.join(directory, "repo");
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", "--shared", process.cwd(), repository]);
  execFileSync("git", ["-C", repository, "checkout", "--quiet", "--detach", baseSha]);
  const originSha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const entries = changes ?? { [file]: contents };
  for (const [changedPath, changedContents] of Object.entries(entries)) {
    const target = path.join(repository, changedPath);
    if (changedContents === null) {
      await rm(target, { force: true });
    } else {
      await mkdir(path.dirname(target), { recursive: true });
      const contentsForWrite = changedPath.endsWith(".ts") || changedPath.endsWith(".svg")
        ? Buffer.from(Buffer.isBuffer(changedContents) ? changedContents.toString("utf8").replace(/\r\n/g, "\n")
          : String(changedContents).replace(/\r\n/g, "\n"))
        : changedContents;
      await writeFile(target, contentsForWrite);
    }
  }
  execFileSync("git", ["-C", repository, "add", "-A"]);
  execFileSync("git", ["-C", repository, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
    "commit", "--quiet", "-m", "compatible training context handoff fixture"]);
  const candidateSha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return { repository, originSha, candidateSha };
}

async function createAppOnlyAuthMarkerRepository() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-auth-app-only-handoff-"));
  directories.push(directory);
  const repository = path.join(directory, "repo");
  await mkdir(path.join(repository, "prisma", "migrations", "fixture"), { recursive: true });
  execFileSync("git", ["-C", repository, "init", "--quiet"]);
  await writeFile(path.join(repository, "prisma", "migrations", "fixture", "migration.sql"), "-- current schema fixture\n");
  execFileSync("git", ["-C", repository, "add", "prisma"]);
  execFileSync("git", ["-C", repository, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
    "commit", "--quiet", "-m", "current app schema"]);
  const deploySha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const markerPath = path.join(directory, "marker");
  const markerText = [
    "schemaVersion=3",
    `manifestId=${AUTH_MULTIUSER_MANIFEST.id}`,
    `migrationOriginSha=${"f".repeat(40)}`,
    `deploySha=${"e".repeat(40)}`,
    "state=app-ready",
    "workflowRunId=40123456791",
    "workflowRunAttempt=1",
    `authorizationId=${"a".repeat(32)}`,
    `lineageDigest=${"b".repeat(64)}`,
    "spawnState=started",
    `sourceMarkerDigest=${"c".repeat(64)}`,
    `compatibilityDigest=${"d".repeat(64)}`,
    "",
  ].join("\n");
  await writeFile(markerPath, markerText);
  return { repository, deploySha, markerPath };
}

const compatible = {
  changedPaths: [".github/workflows/deploy-production.yml", "tests/deploy-script-ordering.test.ts"],
  isAncestor: true,
  criticalObjects: {
    prisma: "a".repeat(40),
    "docker-compose.prod.yml": "b".repeat(40),
    "package.json": "c".repeat(40),
    "package-lock.json": "d".repeat(40),
  },
};

beforeAll(() => {
  ensureHandoffHistory();
});

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, {
    recursive: true, force: true, maxRetries: 5, retryDelay: 100, // git may still write to the clone in the background
  })));
});

describe("schema deploy compatibility handoff", () => {
  it("binds a V2 pre-DDL backup to its V3 schema-ready successor across the marker upgrade", () => {
    const backup = trainingSessionContextMarkerText({
      releaseSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      state: "schema-applied",
    });
    const parsedBackup = parseSchemaDeployMarker(backup);
    const sourceDigest = parsedBackup.digest;
    const prior = parsedBackup.marker;
    const current = [
      "schemaVersion=3",
      `manifestId=${prior.manifestId}`,
      `migrationOriginSha=${TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA}`,
      `deploySha=${DEPLOY_SHA}`,
      "state=app-ready",
      `workflowRunId=${prior.workflowRunId}`,
      `workflowRunAttempt=${prior.workflowRunAttempt}`,
      `authorizationId=${prior.authorizationId}`,
      `lineageDigest=${prior.lineageDigest}`,
      `spawnState=${prior.spawnState}`,
      `sourceMarkerDigest=${sourceDigest}`,
      `compatibilityDigest=${"c".repeat(64)}`,
      "",
    ].join("\n");

    expect(matchesPreDdlCaptureMarkerWitness(backup, current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA)).toBe(true);
    expect(matchesPreDdlCaptureMarkerWitness(backup, current, "f".repeat(40))).toBe(false);
    expect(matchesPreDdlCaptureMarkerWitness(backup, current.replace(sourceDigest, "d".repeat(64)),
      TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA)).toBe(false);
    expect(matchesPreDdlCaptureMarkerWitness(backup.replace(TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA, "e".repeat(40)),
      current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA)).toBe(false);
  });

  it("accepts one digest-bound V2-to-V3-to-V3 pre-DDL marker chain and rejects broken links", () => {
    const capture = trainingSessionContextMarkerText({
      releaseSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      state: "schema-applied",
    });
    const captureDigest = parseSchemaDeployMarker(capture).digest;
    const source = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: DEPLOY_SHA,
      sourceMarkerDigest: captureDigest,
      state: "schema-applied",
    });
    const sourceDigest = parseSchemaDeployMarker(source).digest;
    const current = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: currentTestSha(),
      sourceMarkerDigest: sourceDigest,
    });

    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, source, current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(true);
    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, source, current.replace(sourceDigest, "e".repeat(64)), TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(false);
    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, source.replace("deploySha=" + DEPLOY_SHA, "deploySha=invalid"), current,
      TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(false);
    expect(matchesPreDdlCaptureMarkerWitnessChain(capture, source, current, "f".repeat(40))).toBe(false);
  });

  it("accepts a longer exact marker chain left by repeated failed candidate attempts", () => {
    const capture = trainingSessionContextMarkerText({
      releaseSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      state: "schema-applied",
    });
    const first = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: DEPLOY_SHA,
      sourceMarkerDigest: parseSchemaDeployMarker(capture).digest,
      state: "schema-applied",
    });
    const second = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: "a".repeat(40),
      sourceMarkerDigest: parseSchemaDeployMarker(first).digest,
      state: "app-ready",
    });
    const current = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: currentTestSha(),
      sourceMarkerDigest: parseSchemaDeployMarker(second).digest,
    });
    const backups = [capture, first, second];

    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, backups, current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(true);
    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, [capture, second], current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(false);
    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, [...backups, second], current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(false);
  });

  it("validates an admitted V3 capture root before accepting a two-hop marker chain", () => {
    const capture = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      sourceMarkerDigest: "a".repeat(64),
      state: "schema-applied",
    });
    const source = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: DEPLOY_SHA,
      sourceMarkerDigest: parseSchemaDeployMarker(capture).digest,
      state: "schema-applied",
    });
    const current = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: currentTestSha(),
      sourceMarkerDigest: parseSchemaDeployMarker(source).digest,
    });

    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture, source, current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(true);
    expect(matchesPreDdlCaptureMarkerWitnessChain(
      capture.replace(`compatibilityDigest=${"c".repeat(64)}`, "compatibilityDigest=invalid"),
      source, current, TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
    )).toBe(false);
  });

  it("preserves the terminal marker newline through Base64 transport", () => {
    const markerText = [
      "schemaVersion=3",
      "manifestId=auth-multiuser-v1",
      `migrationOriginSha=${AUTH_MULTIUSER_MIGRATION_APP_SHA}`,
      `deploySha=${currentTestSha()}`,
      "state=app-ready",
      "workflowRunId=44842238326",
      "workflowRunAttempt=1",
      `authorizationId=${"a".repeat(64)}`,
      `lineageDigest=${"b".repeat(64)}`,
      "spawnState=started",
      `sourceMarkerDigest=${"c".repeat(64)}`,
      `compatibilityDigest=${"d".repeat(64)}`,
      "",
    ].join("\n");
    const markerBase64 = Buffer.from(markerText, "utf8").toString("base64");
    const transportedMarkerText = Buffer.from(markerBase64, "base64").toString("utf8");
    const expectedDigest = parseSchemaDeployMarker(markerText).digest;

    expect(markerText.endsWith("\n")).toBe(true);
    expect(transportedMarkerText).toBe(markerText);
    expect(parseSchemaDeployMarker(transportedMarkerText).digest).toBe(expectedDigest);
    expect(parseSchemaDeployMarker(markerText.replace(/\n$/, "")).digest).not.toBe(expectedDigest);
  });

  it("keeps Auth/V4 handoff provenance without historical file allowlists", () => {
    const releasePaths = [
      "docker-compose.candidate.prod.yml",
      "src/instrumentation.ts",
      "scripts/deploy.sh",
      "scripts/production-route-primitives.sh",
      "scripts/production-traffic-cutover.sh",
    ];
    const criticalObjects = { prisma: "a".repeat(40) };
    const compatibility = {
      changedPaths: releasePaths,
      changedPathObjects: {},
      isAncestor: true,
      criticalObjects,
    };
    const authHandoff = evaluateSchemaDeployHandoff({
      markerText: authMultiuserMarkerText(),
      deploySha: "f".repeat(40),
      ...compatibility,
    });
    expect(authHandoff).toMatchObject({
      action: "write",
      marker: { manifestId: AUTH_MULTIUSER_MANIFEST.id, migrationOriginSha: AUTH_MULTIUSER_MIGRATION_APP_SHA },
    });
    expect(evaluateSchemaDeployHandoff({
      markerText: authMultiuserMarkerText(),
      deploySha: "f".repeat(40),
      ...compatibility,
      changedPaths: [...releasePaths, "src/modules/auth/unreviewed.ts"],
    }).action).toBe("write");

    const v4Handoff = evaluateSchemaDeployHandoff({
      markerText: v4MigrationMarkerText({ state: "app-ready" }),
      deploySha: "e".repeat(40),
      ...compatibility,
      changedPaths: [...releasePaths, "src/modules/model-episodes/unreviewed.ts"],
    });
    expect(v4Handoff).toMatchObject({
      action: "write",
      marker: { migrationOriginSha: V4_MIGRATION_SHA, deploySha: "e".repeat(40) },
    });
  });

  it("allows the production Compose file in the reviewed schema handoff path", () => {
    const handoff = evaluateSchemaDeployHandoff({
      markerText: markerText(),
      deploySha: currentTestSha(),
      changedPaths: ["docker-compose.prod.yml"],
      changedPathObjects: {},
      isAncestor: true,
      criticalObjects: { prisma: "a".repeat(40) },
    });

    expect(handoff.action).toBe("write");
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText(),
      deploySha: currentTestSha(),
      changedPaths: ["prisma/migrations/example/migration.sql"],
      changedPathObjects: {},
      isAncestor: true,
      criticalObjects: { prisma: "a".repeat(40) },
    })).toThrow(/outside the reviewed deploy compatibility allowlist/);
  });

  it("checks an app-ready Auth marker without its historical Git origin", async () => {
    const { repository, deploySha, markerPath } = await createAppOnlyAuthMarkerRepository();
    const script = path.resolve("scripts/production-schema-deploy-handoff.mjs");

    execFileSync(process.execPath, [script, "--check", markerPath, deploySha, repository], { cwd: process.cwd() });
  });

  it.skipIf(process.platform === "win32")("advances an app-ready Auth marker without its historical Git origin", async () => {
    const { repository, deploySha, markerPath } = await createAppOnlyAuthMarkerRepository();
    const script = path.resolve("scripts/production-schema-deploy-handoff.mjs");

    execFileSync(process.execPath, [script, "--apply", markerPath, deploySha, repository], { cwd: process.cwd() });

    expect(parseSchemaDeployMarker(await readFile(markerPath, "utf8")).marker).toMatchObject({
      manifestId: AUTH_MULTIUSER_MANIFEST.id,
      migrationOriginSha: "f".repeat(40),
      deploySha,
      state: "schema-applied",
    });
  }, 15_000);

  it("keeps Auth provenance and Training capture witness integrity", () => {
    const previousDeploySha = currentTestSha();
    const previousCompatibility = readGitCompatibility(process.cwd(), previousDeploySha,
      AUTH_MULTIUSER_MIGRATION_APP_SHA, AUTH_MULTIUSER_MANIFEST.id);
    const handoff = evaluateSchemaDeployHandoff({
      markerText: authMultiuserMarkerText(),
      deploySha: previousDeploySha,
      ...previousCompatibility,
    });
    const appReadyMarker = renderSchemaDeployTransition(handoff.bytes, "app-ready");
    expect(validateAuthMarkerForTrainingMigrationHandoff(appReadyMarker, {
      liveAppSha: previousDeploySha,
    })).toMatchObject({ deploySha: previousDeploySha, state: "app-ready" });

    const sourceMarkerWitness = {
      ...validateAuthMarkerForTrainingMigrationHandoff(appReadyMarker, {
        liveAppSha: previousDeploySha,
      }),
      liveAppSha: previousDeploySha,
    };
    const capturePreflight = {
      manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id,
      preflightMode: "pre-maintenance",
      releaseSha: currentTestSha(),
      readyForOwnerAuthorization: false,
      readyForPreMaintenance: true,
      blockers: [],
      sourceReleaseMarker: sourceMarkerWitness,
    };
    expect(validateTrainingCaptureMarkerWitness({
      markerText: appReadyMarker,
      preflightResult: capturePreflight,
      expectedReleaseSha: currentTestSha(),
      liveAppSha: previousDeploySha,
    })).toMatchObject({ digest: sourceMarkerWitness.digest, deploySha: previousDeploySha, state: "app-ready" });
    expect(() => validateTrainingCaptureMarkerWitness({
      markerText: appReadyMarker,
      preflightResult: { ...capturePreflight, sourceReleaseMarker: { ...sourceMarkerWitness, digest: "0".repeat(64) } },
      expectedReleaseSha: currentTestSha(),
      liveAppSha: previousDeploySha,
    })).toThrow(/differs from successful Training/);
    expect(() => validateAuthMarkerForTrainingMigrationHandoff(appReadyMarker, {
      liveAppSha: "f".repeat(40),
    })).toThrow(/not the exact live Auth app-ready handoff/);
    const alteredAuthOrigin = appReadyMarker.toString("utf8").replace(
      `migrationOriginSha=${AUTH_MULTIUSER_MIGRATION_ORIGIN_SHA}`,
      `migrationOriginSha=${"f".repeat(40)}`,
    );
    expect(() => validateAuthMarkerForTrainingMigrationHandoff(alteredAuthOrigin, {
      liveAppSha: previousDeploySha,
    })).toThrow(/not the exact live Auth app-ready handoff/);
    for (const invalidPreflight of [
      { ...capturePreflight, manifestId: "unified-v4-republication-v1" },
      { ...capturePreflight, releaseSha: TRAINING_MIGRATION_SHA },
      { ...capturePreflight, preflightMode: "preflight" },
      { ...capturePreflight, readyForOwnerAuthorization: true },
      { ...capturePreflight, readyForPreMaintenance: false },
    ]) {
      expect(() => validateTrainingCaptureMarkerWitness({
        markerText: appReadyMarker,
        preflightResult: invalidPreflight,
        expectedReleaseSha: currentTestSha(),
        liveAppSha: previousDeploySha,
      })).toThrow(/successful exact-SHA Training pre-maintenance evidence/);
    }
    expect(() => validateTrainingCaptureMarkerWitness({
      markerText: appReadyMarker,
      preflightResult: capturePreflight,
      expectedReleaseSha: TRAINING_MIGRATION_SHA,
      liveAppSha: previousDeploySha,
    })).toThrow(/successful exact-SHA Training pre-maintenance evidence/);
  });

  it("captures a retained Training app-ready marker as the next migration predecessor", () => {
    const liveAppSha = TRAINING_APP_READY_SHA;
    const migrationOriginSha = TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA;
    const compatibility = readGitCompatibility(process.cwd(), liveAppSha,
      migrationOriginSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    const expectedCompatibilityDigest = compatibilityDigest({ migrationOriginSha, deploySha: liveAppSha, ...compatibility });
    const markerText = trainingSessionContextV3MarkerText({
      migrationOriginSha, deploySha: liveAppSha, sourceMarkerDigest: "b".repeat(64),
      compatibilityDigest: expectedCompatibilityDigest,
    });
    const sourceMarkerWitness = {
      ...validateTrainingMigrationSourceMarkerForHandoff(markerText, { liveAppSha, repositoryPath: process.cwd() }),
      liveAppSha,
    };
    const preflightResult = {
      manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id,
      preflightMode: "pre-maintenance",
      releaseSha: currentTestSha(),
      readyForOwnerAuthorization: false,
      readyForPreMaintenance: true,
      blockers: [],
      sourceReleaseMarker: sourceMarkerWitness,
    };

    expect(validateTrainingCaptureMarkerWitness({
      markerText, preflightResult, expectedReleaseSha: currentTestSha(), liveAppSha, repositoryPath: process.cwd(),
    })).toMatchObject({ manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id, deploySha: liveAppSha, state: "app-ready" });
    expect(() => validateTrainingCaptureMarkerWitness({
      markerText, preflightResult, expectedReleaseSha: currentTestSha(), liveAppSha: TRAINING_MIGRATION_SHA,
      repositoryPath: process.cwd(),
    })).toThrow(/exact live app-ready schema handoff/);
  });

  it("accepts a Training app-ready marker only for the exact live compatible release", () => {
    const liveAppSha = TRAINING_APP_READY_SHA;
    const compatibility = readGitCompatibility(process.cwd(), liveAppSha,
      TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    const markerText = trainingSessionContextV3MarkerText({
      migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
      deploySha: liveAppSha,
      sourceMarkerDigest: "b".repeat(64),
      compatibilityDigest: compatibilityDigest({
        migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
        deploySha: liveAppSha,
        ...compatibility,
      }),
    });

    expect(validateTrainingMigrationSourceMarkerForHandoff(markerText, {
      liveAppSha, repositoryPath: process.cwd(),
    })).toMatchObject({ manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id, deploySha: liveAppSha, state: "app-ready" });
    expect(() => validateTrainingMigrationSourceMarkerForHandoff(markerText, {
      liveAppSha: TRAINING_MIGRATION_SHA, repositoryPath: process.cwd(),
    })).toThrow(/exact live app-ready schema handoff/);
    expect(() => validateTrainingMigrationSourceMarkerForHandoff(markerText, {
      liveAppSha, repositoryPath: "",
    })).toThrow(/requires the exact release repository/);
    expect(() => validateTrainingMigrationSourceMarkerForHandoff(markerText.replace(
      `compatibilityDigest=${compatibilityDigest({
        migrationOriginSha: TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA,
        deploySha: liveAppSha,
        ...compatibility,
      })}`,
      `compatibilityDigest=${"e".repeat(64)}`,
    ), { liveAppSha, repositoryPath: process.cwd() })).toThrow();
  });
  it("hands off the Auth app-ready marker while retaining migration provenance", async () => {
    const deploySha = currentTestSha();
    const compatibility = readGitCompatibility(process.cwd(), deploySha,
      AUTH_MULTIUSER_MIGRATION_APP_SHA, AUTH_MULTIUSER_MANIFEST.id);
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-auth-schema-handoff-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    await writeFile(markerPath, authMultiuserMarkerText(), { flag: "wx", mode: 0o600 });

    const handoff = evaluateSchemaDeployHandoff({
      markerText: await readFile(markerPath, "utf8"), deploySha, ...compatibility,
    });
    expect(handoff).toMatchObject({ action: "write", marker: {
      manifestId: AUTH_MULTIUSER_MANIFEST.id,
      migrationOriginSha: AUTH_MULTIUSER_MIGRATION_APP_SHA,
      deploySha,
      state: "schema-applied",
      workflowRunId: "40123456791",
    } });
    expect(evaluateSchemaDeployHandoff({ markerText: handoff.bytes, deploySha, ...compatibility }).action).toBe("replay");
    expect(() => evaluateSchemaDeployHandoff({
      markerText: authMultiuserMarkerText({ state: "schema-applied" }), deploySha, ...compatibility,
    })).toThrow(/Auth migration marker run, lineage, origin, or state is not admitted/);
  }, 30_000);
  it.skipIf(process.platform === "win32")("atomically publishes and replays the Auth V3 handoff through the normal marker path", async () => {
    const deploySha = currentTestSha();
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-auth-schema-handoff-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    await writeFile(markerPath, authMultiuserMarkerText(), { flag: "wx", mode: 0o600 });
    const handoff = await applySchemaDeployHandoff({ markerPath, deploySha, repo: process.cwd() });
    expect(handoff).toMatchObject({ action: "write", marker: {
      manifestId: AUTH_MULTIUSER_MANIFEST.id,
      migrationOriginSha: AUTH_MULTIUSER_MIGRATION_APP_SHA,
      deploySha,
      state: "schema-applied",
    } });
    expect((await applySchemaDeployHandoff({ markerPath, deploySha, repo: process.cwd() })).action).toBe("replay");
  }, 30_000);

  it("hands off the dynamic-workout marker only across an exact migration tree and unchanged nullable-session reader", async () => {
    const { repository, originSha, candidateSha } = await createDynamicWorkoutHandoffRepository();
    const compatibility = readGitCompatibility(repository, candidateSha, originSha, DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.id);
    expect(compatibility.isAncestor).toBe(true);
    expect(compatibility.changedPaths).toEqual(["tests/dynamic-release-compatibility.txt"]);
    expect(Object.keys(compatibility.criticalObjects)).toContain("src/modules/training");
    expect(Object.keys(compatibility.criticalObjects)).toContain(".github/workflows");
    expect(Object.keys(compatibility.criticalObjects)).toContain("scripts/production-app-capabilities.json");

    const sourceMarker = dynamicWorkoutMarkerText(originSha);
    const handoff = evaluateSchemaDeployHandoff({ markerText: sourceMarker, deploySha: candidateSha, ...compatibility });
    expect(handoff).toMatchObject({ action: "write", marker: {
      manifestId: DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.id,
      migrationOriginSha: originSha,
      deploySha: candidateSha,
      state: "schema-applied",
    } });
    const replay = evaluateSchemaDeployHandoff({ markerText: handoff.bytes, deploySha: candidateSha, ...compatibility });
    expect(replay.action).toBe("replay");

    const trainingService = path.join(repository, "src/modules/training/training.service.ts");
    await writeFile(trainingService, `${await readFile(trainingService, "utf8")}\n// incompatible reader change\n`);
    execFileSync("git", ["-C", repository, "add", "src/modules/training/training.service.ts"]);
    execFileSync("git", ["-C", repository, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
      "commit", "--quiet", "-m", "change nullable relation reader"]);
    const incompatibleSha = execFileSync("git", ["-C", repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(() => readGitCompatibility(repository, incompatibleSha, originSha, DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.id))
      .toThrow(/src\/modules\/training differs from the migration origin/);

    const workflowFixture = await createDynamicWorkoutHandoffRepository();
    const migrationWorkflow = path.join(workflowFixture.repository, ".github/workflows/production-migrate.yml");
    await writeFile(migrationWorkflow, `${await readFile(migrationWorkflow, "utf8")}\n# changed migration authorization workflow\n`);
    execFileSync("git", ["-C", workflowFixture.repository, "add", ".github/workflows/production-migrate.yml"]);
    execFileSync("git", ["-C", workflowFixture.repository, "-c", "user.name=BodyCast tests", "-c", "user.email=test@example.invalid",
      "commit", "--quiet", "-m", "change migration authorization workflow"]);
    const workflowChangedSha = execFileSync("git", ["-C", workflowFixture.repository, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(() => readGitCompatibility(workflowFixture.repository, workflowChangedSha, workflowFixture.originSha, DYNAMIC_WORKOUT_HEALTH_SYNC_MANIFEST.id))
      .toThrow(/\.github\/workflows differs from the migration origin/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: dynamicWorkoutMarkerText(originSha, { workflowRunId: "0" }),
      deploySha: candidateSha,
      ...compatibility,
    })).toThrow(/marker run, lineage, origin, or state is not admitted/);
  }, 120_000);

  it("admits only the exact SHA of the new manifest's successful schema-applied marker", () => {
    const marker = v4MigrationMarkerText();
    expect(evaluateSchemaDeployHandoff({ markerText: marker, deploySha: V4_MIGRATION_SHA })).toMatchObject({
      action: "not-needed",
      marker: { manifestId: "unified-v4-republication-v1", releaseSha: V4_MIGRATION_SHA, state: "schema-applied", spawnState: "started" },
    });
    expect(() => evaluateSchemaDeployHandoff({ markerText: marker, deploySha: "a".repeat(40) }))
      .toThrow(/V4 migration marker/);
    expect(() => evaluateSchemaDeployHandoff({ markerText: v4MigrationMarkerText({ spawnState: "not-started" }), deploySha: V4_MIGRATION_SHA }))
      .toThrow(/V4 migration marker/);
    expect(() => evaluateSchemaDeployHandoff({ markerText: v4MigrationMarkerText({ workflowRunId: "0" }), deploySha: V4_MIGRATION_SHA }))
      .toThrow(/V4 migration marker/);
  });

  it("hands off the V4 app-ready marker while retaining lineage and replay behavior", () => {
    const candidateSha = v4TestCandidateSha();
    const compatibility = readGitCompatibility(process.cwd(), candidateSha, V4_REPUBLICATION_MIGRATION_ORIGIN_SHA);
    expect(compatibility.isAncestor).toBe(true);
    expect(compatibility.changedPaths).toContain("scripts/unified-v4-activate-replay.ts");
    expect(compatibility.changedPaths).toContain("src/modules/model-episodes/unified-rollout-v4.service.ts");

    const plan = evaluateSchemaDeployHandoff({
      markerText: v4AppReadyMarkerText(), deploySha: candidateSha, ...compatibility,
    });
    expect(plan).toMatchObject({
      action: "write",
      marker: {
        manifestId: V4_REPUBLICATION_HANDOFF_PROVENANCE.manifestId,
        migrationOriginSha: V4_REPUBLICATION_MIGRATION_ORIGIN_SHA,
        deploySha: candidateSha,
        state: "schema-applied",
        workflowRunId: V4_REPUBLICATION_HANDOFF_PROVENANCE.workflowRunId,
        workflowRunAttempt: V4_REPUBLICATION_HANDOFF_PROVENANCE.workflowRunAttempt,
        authorizationId: V4_REPUBLICATION_HANDOFF_PROVENANCE.authorizationId,
        lineageDigest: V4_REPUBLICATION_HANDOFF_PROVENANCE.lineageDigest,
        spawnState: "started",
      },
    });
    expect(evaluateSchemaDeployHandoff({ markerText: plan.bytes, deploySha: candidateSha, ...compatibility }).action)
      .toBe("replay");
  }, 30_000);
  it("blocks invalid V4 marker provenance and non-descendant handoffs", () => {
    const candidateSha = v4TestCandidateSha();
    const compatibility = readGitCompatibility(process.cwd(), candidateSha, V4_REPUBLICATION_MIGRATION_ORIGIN_SHA);
    for (const marker of [
      v4AppReadyMarkerText({ workflowRunId: "38447647404" }),
      v4AppReadyMarkerText({ lineageDigest: "d".repeat(64) }),
      v4AppReadyMarkerText({ manifestId: "active-energy-unified-v2" }),
      v4AppReadyMarkerText({ releaseSha: "a".repeat(40) }),
      v4AppReadyMarkerText({ spawnState: "not-started" }),
      v4AppReadyMarkerText().replace("schemaVersion=2", "schemaVersion=3"),
    ]) {
      expect(() => evaluateSchemaDeployHandoff({ markerText: marker, deploySha: candidateSha, ...compatibility })).toThrow();
    }
    expect(evaluateSchemaDeployHandoff({
      markerText: v4AppReadyMarkerText(), deploySha: candidateSha, ...compatibility, isAncestor: false,
    })).toMatchObject({
      action: "write",
      marker: {
        migrationOriginSha: V4_REPUBLICATION_MIGRATION_ORIGIN_SHA,
        deploySha: candidateSha,
        state: "schema-applied",
      },
    });
  }, 30_000);
  it("accepts the real migration-origin descendant whose runtime trees match", () => {
    const compatibility = readGitCompatibility(process.cwd(), DEPLOY_SHA);
    const plan = evaluateSchemaDeployHandoff({
      markerText: markerText(), deploySha: DEPLOY_SHA, ...compatibility,
    });
    expect(plan.action).toBe("write");
    expect(plan.marker.migrationOriginSha).toBe(SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA);
    expect(plan.marker.deploySha).toBe(DEPLOY_SHA);
    expect(plan.marker.authorizationId).toBe(provenance.authorizationId);
    expect(plan.marker.lineageDigest).toBe(provenance.lineageDigest);
    expect(plan.marker.sourceMarkerDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("blocks this release candidate from the old schema handoff while its new migrations are pending", () => {
    const candidateSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: process.cwd(), encoding: "utf8",
    }).trim();
    expect(() => readGitCompatibility(process.cwd(), candidateSha))
      .toThrow("Schema deploy handoff blocked: prisma differs from the migration origin");
  });

  it("allows the reviewed transient-water paths but keeps adjacent raw and persistence paths blocked", () => {
    const reviewedDerivedPaths = [
      "src/modules/model-episodes/transient-exercise-water-episode-time-v2.ts",
      "src/modules/training/experimental-transient-exercise-water-shadow.service.ts",
    ];
    expect(evaluateSchemaDeployHandoff({
      markerText: markerText(), deploySha: DEPLOY_SHA,
      ...compatible, changedPaths: reviewedDerivedPaths,
    }).action).toBe("write");

    for (const changedPath of [
      "src/modules/training/training-session.service.ts",
      "src/modules/model-episodes/model-episode.service.ts",
      "prisma/schema.prisma",
    ]) {
      expect(() => evaluateSchemaDeployHandoff({
        markerText: markerText(), deploySha: DEPLOY_SHA,
        ...compatible, changedPaths: [changedPath],
      })).toThrow(/allowlist/);
    }
  });

  it("rejects runtime drift, a foreign SHA, tampered provenance, and a non-descendant", () => {
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText(), deploySha: DEPLOY_SHA,
      ...compatible, changedPaths: ["prisma/schema.prisma"],
    })).toThrow(/allowlist/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText(), deploySha: DEPLOY_SHA,
      ...compatible, changedPaths: ["scripts/unified-v4-activate-replay.ts"],
    })).toThrow(/allowlist/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText(), deploySha: DEPLOY_SHA,
      ...compatible, changedPaths: ["src/modules/model-episodes/model-episode.service.ts"],
    })).toThrow(/allowlist/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText({ releaseSha: "a".repeat(40) }), deploySha: DEPLOY_SHA, ...compatible,
    })).toThrow(/migration origin/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText({ lineageDigest: "b".repeat(64) }), deploySha: DEPLOY_SHA, ...compatible,
    })).toThrow(/provenance/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: markerText(), deploySha: "c".repeat(40), ...compatible, isAncestor: false,
    })).toThrow(/descendant/);
  });

  it("replays one identical handoff, advances an app-ready marker, and rejects tampered proof", () => {
    const first = evaluateSchemaDeployHandoff({ markerText: markerText(), deploySha: DEPLOY_SHA, ...compatible });
    const replay = evaluateSchemaDeployHandoff({ markerText: first.bytes, deploySha: DEPLOY_SHA, ...compatible });
    expect(replay.action).toBe("replay");
    const appReady = renderSchemaDeployTransition(first.bytes, "app-ready").toString("utf8");
    expect(appReady).toContain("state=app-ready");
    expect(appReady).toContain(`migrationOriginSha=${SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA}`);
    const advancedSha = "f".repeat(40);
    const advanced = evaluateSchemaDeployHandoff({
      markerText: appReady,
      deploySha: advancedSha,
      ...compatible,
      changedPaths: [
        ...compatible.changedPaths,
        "Dockerfile",
        "scripts/production-full-history-recalculate.ts",
        "src/modules/model-episodes/full-history-recalculation.service.ts",
      ],
    });
    expect(advanced.action).toBe("write");
    expect(advanced.marker.deploySha).toBe(advancedSha);
    expect(advanced.marker.state).toBe("schema-applied");
    expect(advanced.marker.migrationOriginSha).toBe(SCHEMA_DEPLOY_MIGRATION_ORIGIN_SHA);
    for (const invalidState of ["v4-ready", "database-restored", "rollback-app-ready"]) {
      const recoveryMarker = renderSchemaDeployTransition(first.bytes, invalidState);
      expect(() => evaluateSchemaDeployHandoff({
        markerText: recoveryMarker,
        deploySha: advancedSha,
        ...compatible,
      })).toThrow(/existing handoff state cannot advance/);
    }
    expect(() => evaluateSchemaDeployHandoff({
      markerText: appReady,
      deploySha: advancedSha,
      ...compatible,
      changedPaths: ["src/modules/model-episodes/model-episode.service.ts"],
    })).toThrow(/allowlist/);
    const parsed = parseSchemaDeployMarker(first.bytes);
    const tampered = first.bytes.toString("utf8").replace(parsed.marker.compatibilityDigest, "e".repeat(64));
    expect(() => evaluateSchemaDeployHandoff({
      markerText: tampered, deploySha: DEPLOY_SHA, ...compatible,
    })).toThrow(/does not match this deploy candidate/);
  });

  it("leaves the migration marker unchanged when publication is interrupted", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-schema-handoff-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    const original = markerText();
    await writeFile(markerPath, original, { flag: "wx" });
    await expect(applySchemaDeployHandoff({
      markerPath, deploySha: DEPLOY_SHA, repo: process.cwd(),
      beforeRename: () => { throw new Error("interrupted before publish"); },
    })).rejects.toThrow(/interrupted before publish/);
    expect(await readFile(markerPath, "utf8")).toBe(original);
  });

  it.skipIf(process.platform === "win32")("atomically hands off the V4 app-ready marker, preserves its lineage, and safely replays the exact SHA", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-v4-schema-handoff-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    const original = v4AppReadyMarkerText();
    const candidateSha = v4TestCandidateSha();
    await writeFile(markerPath, original, { flag: "wx", mode: 0o600 });
    await expect(applySchemaDeployHandoff({
      markerPath, deploySha: candidateSha, repo: process.cwd(),
      beforeRename: () => { throw new Error("interrupted before publish"); },
    })).rejects.toThrow(/interrupted before publish/);
    expect(await readFile(markerPath, "utf8")).toBe(original);
    expect((await readdir(directory)).sort()).toEqual(["marker"]);
    const published = await applySchemaDeployHandoff({ markerPath, deploySha: candidateSha, repo: process.cwd() });
    expect(published.action).toBe("write");
    expect(published.marker).toMatchObject({
      manifestId: "unified-v4-republication-v1",
      migrationOriginSha: V4_REPUBLICATION_MIGRATION_ORIGIN_SHA,
      deploySha: candidateSha,
      state: "schema-applied",
      workflowRunId: V4_REPUBLICATION_HANDOFF_PROVENANCE.workflowRunId,
      authorizationId: V4_REPUBLICATION_HANDOFF_PROVENANCE.authorizationId,
      lineageDigest: V4_REPUBLICATION_HANDOFF_PROVENANCE.lineageDigest,
    });
    const replay = await applySchemaDeployHandoff({ markerPath, deploySha: candidateSha, repo: process.cwd() });
    expect(replay.action).toBe("replay");
    expect((await readFile(markerPath, "utf8")).split("\n")).toContain(`migrationOriginSha=${V4_REPUBLICATION_MIGRATION_ORIGIN_SHA}`);
  }, 30_000);

  it("does not overwrite a V4 marker changed during the handoff write", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-v4-schema-handoff-race-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    const candidateSha = v4TestCandidateSha();
    const original = v4AppReadyMarkerText();
    const concurrentMarker = v4AppReadyMarkerText({ lineageDigest: "d".repeat(64) });
    await writeFile(markerPath, original, { flag: "wx", mode: 0o600 });
    await expect(applySchemaDeployHandoff({
      markerPath, deploySha: candidateSha, repo: process.cwd(),
      beforeRename: () => writeFile(markerPath, concurrentMarker),
    })).rejects.toThrow(/marker changed during compatibility handoff/);
    expect(await readFile(markerPath, "utf8")).toBe(concurrentMarker);
    expect((await readdir(directory)).sort()).toEqual(["marker"]);
  }, 30_000);

  it("converts an exact Training schema-applied marker to V3 and replays idempotently", () => {
    const compatibility = readGitCompatibility(process.cwd(), TRAINING_MIGRATION_SHA,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    expect(compatibility.changedPaths).toEqual([]);
    expect(compatibility.criticalObjects).toEqual({
      prisma: execFileSync("git", ["rev-parse", `${TRAINING_MIGRATION_SHA}:prisma`], { encoding: "utf8" }).trim(),
    });
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: "f".repeat(40),
      ...compatibility,
    })).toThrow(/requires the app deploy SHA to equal the exact migration release SHA/);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
      criticalObjects: {},
    })).toThrow(/critical object proof for prisma is incomplete/);

    const plan = evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
    });
    expect(plan.action).toBe("write");
    expect(plan.marker).toMatchObject({
      manifestId: TRAINING_MUTATION_LEDGER_MANIFEST.id,
      migrationOriginSha: TRAINING_MIGRATION_SHA,
      deploySha: TRAINING_MIGRATION_SHA,
      state: "schema-applied",
      workflowRunId: "40123456790",
      workflowRunAttempt: 1,
      authorizationId: "training-migration-authorization-01",
      lineageDigest: "b".repeat(64),
      spawnState: "started",
    });
    const replay = evaluateSchemaDeployHandoff({
      markerText: plan.bytes,
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
    });
    expect(replay.action).toBe("replay");
    expect(parseSchemaDeployMarker(renderSchemaDeployTransition(plan.bytes, "app-ready")).marker)
      .toMatchObject({ manifestId: TRAINING_MUTATION_LEDGER_MANIFEST.id, state: "app-ready" });
  });

  it("validates and checks a Training V3 app-ready marker through the deployed CLI", async () => {
    const compatibility = readGitCompatibility(process.cwd(), TRAINING_MIGRATION_SHA,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    const schemaApplied = evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
    });
    const appReady = renderSchemaDeployTransition(schemaApplied.bytes, "app-ready");
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-training-v3-cli-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    await writeFile(markerPath, appReady);
    const script = path.resolve("scripts/production-schema-deploy-handoff.mjs");

    execFileSync(process.execPath, [script, "--validate-marker", markerPath], { cwd: process.cwd() });
    execFileSync(process.execPath, [script, "--check", markerPath, TRAINING_MIGRATION_SHA, process.cwd()], { cwd: process.cwd() });
  // This validates the migration path once in-process and twice through the
  // deployed CLI, so allow headroom for the Windows Git subprocess cost.
  }, 30_000);

  it.each([
    ["wrong manifest", { manifestId: "unified-v4-republication-v1" }],
    ["wrong release SHA", { releaseSha: "f".repeat(40) }],
    ["wrong marker state", { state: "app-ready" }],
    ["missing run ID", { workflowRunId: "0" }],
    ["invalid attempt", { workflowRunAttempt: 0 }],
    ["malformed authorization", { authorizationId: "bad" }],
    ["malformed lineage", { lineageDigest: "not-a-digest" }],
    ["unacknowledged DDL spawn", { spawnState: "not-started" }],
  ])("fails closed for Training marker with %s", (_label, overrides) => {
    const compatibility = readGitCompatibility(process.cwd(), TRAINING_MIGRATION_SHA,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(overrides),
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
    })).toThrow();
  });

  it("rejects a Training app SHA that differs from the migration SHA", () => {
    const compatibility = readGitCompatibility(process.cwd(), TRAINING_MIGRATION_SHA,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: "e".repeat(40),
      ...compatibility,
    })).toThrow(/deploy SHA to equal the exact migration release SHA/);
  });

  it("accepts only the exact acknowledged training session-context schema marker", () => {
    const plan = evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText(),
      deploySha: TRAINING_MIGRATION_SHA,
    });
    expect(plan.action).toBe("not-needed");
    expect(plan.marker).toMatchObject({
      manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id,
      releaseSha: TRAINING_MIGRATION_SHA,
      state: "schema-applied",
      spawnState: "started",
    });
    for (const overrides of [
      { releaseSha: "e".repeat(40) },
      { state: "app-ready" },
      { workflowRunId: "0" },
      { workflowRunAttempt: 0 },
      { authorizationId: "bad" },
      { lineageDigest: "not-a-digest" },
      { spawnState: "not-started" },
    ]) {
      expect(() => evaluateSchemaDeployHandoff({
        markerText: trainingSessionContextMarkerText(overrides),
        deploySha: TRAINING_MIGRATION_SHA,
      })).toThrow();
    }
  });

  it("hands the Training session-context marker to a tooling-only descendant and rejects runtime changes", async () => {
    const originSha = TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA;
    const toolingCandidate = await createTrainingSessionContextHandoffRepository({
      file: "tests/training-context-handoff-fixture.txt",
      contents: "tooling-only compatibility fixture\n",
    });
    const compatibility = readGitCompatibility(toolingCandidate.repository, toolingCandidate.candidateSha,
      originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    const plan = evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: originSha }),
      deploySha: toolingCandidate.candidateSha,
      ...compatibility,
    });
    expect(plan.action).toBe("write");
    expect(plan.marker).toMatchObject({
      manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id,
      migrationOriginSha: originSha,
      deploySha: toolingCandidate.candidateSha,
      state: "schema-applied",
      workflowRunId: "40123456792",
    });
    const appReady = renderSchemaDeployTransition(plan.bytes, "app-ready");
    expect(parseSchemaDeployMarker(appReady).marker).toMatchObject({
      manifestId: TRAINING_SESSION_CONTEXT_MANIFEST.id,
      deploySha: toolingCandidate.candidateSha,
      state: "app-ready",
    });

    const runtimeCandidate = await createTrainingSessionContextHandoffRepository({
      file: "src/modules/training/training.service.ts",
      contents: `${await readFile(path.join(process.cwd(), "src/modules/training/training.service.ts"), "utf8")}\n// incompatible runtime fixture\n`,
    });
    expect(() => readGitCompatibility(runtimeCandidate.repository, runtimeCandidate.candidateSha,
      runtimeCandidate.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id)).toThrow(/src differs from the migration origin/);
  }, 30_000);

  it("lets a later release change the app once the migrated release is serving", async () => {
    const candidate = await createTrainingSessionContextHandoffRepository({
      file: "src/modules/training/training.service.ts",
      contents: `${await readFile(path.join(process.cwd(), "src/modules/training/training.service.ts"), "utf8")}\n// later app release\n`,
    });
    const markerPath = path.join(path.dirname(candidate.repository), "marker");
    const script = path.resolve("scripts/production-schema-deploy-handoff.mjs");
    const run = (mode) => execFileSync(process.execPath, [script, mode, markerPath, candidate.candidateSha, candidate.repository], { stdio: "pipe" });

    await writeFile(markerPath, trainingSessionContextMarkerText({ releaseSha: candidate.originSha, state: "schema-applied" }));
    expect(() => run("--check")).toThrow(/src differs from the migration origin/);

    await writeFile(markerPath, trainingSessionContextMarkerText({ releaseSha: candidate.originSha, state: "app-ready" }));
    run("--check");
    // Windows cannot fsync a directory, so the write itself is checked on Linux.
    if (process.platform === "win32") return;
    run("--apply");
    expect(parseSchemaDeployMarker(await readFile(markerPath, "utf8")).marker).toMatchObject({
      schemaVersion: 3,
      migrationOriginSha: candidate.originSha,
      deploySha: candidate.candidateSha,
      state: "schema-applied",
    });
    run("--check");
  }, 30_000);

  it("admits the root AGENTS.md documentation change without admitting runtime changes", async () => {
    const originSha = TRAINING_SESSION_CONTEXT_SCHEMA_APPLIED_SHA;
    const documentationCandidate = await createTrainingSessionContextHandoffRepository({
      file: "AGENTS.md",
      contents: "# Training deployment instructions\n\nDocument the verified schema handoff.\n",
    });
    const compatibility = readGitCompatibility(documentationCandidate.repository, documentationCandidate.candidateSha,
      originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(compatibility.changedPaths).toEqual(["AGENTS.md"]);
    expect(evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: originSha }),
      deploySha: documentationCandidate.candidateSha,
      ...compatibility,
    }).action).toBe("write");
  }, 30_000);

  it("admits only the exact Prisma index-name alignment after schema migration preflight", async () => {
    const schema = execFileSync("git", ["cat-file", "blob", "af08b5239cf74f1063fd495e21d597e31390a109"], { encoding: "utf8" });
    const aligned = await createTrainingSessionContextHandoffRepository({
      file: "prisma/schema.prisma",
      contents: schema,
    });
    const compatibility = readGitCompatibility(aligned.repository, aligned.candidateSha,
      aligned.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(compatibility.changedPathObjects).toMatchObject({
      "prisma/schema.prisma": {
        migrationOriginBlob: "e3aefc249564c4dff61ba9f26227f8c5dc2c2cc7",
        deployBlob: "af08b5239cf74f1063fd495e21d597e31390a109",
      },
    });
    expect(evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: aligned.originSha }),
      deploySha: aligned.candidateSha,
      ...compatibility,
    }).action).toBe("write");

    const altered = await createTrainingSessionContextHandoffRepository({
      file: "prisma/schema.prisma",
      contents: schema.replace("trainingLocalDate_idx", "trainingLocalDate_bad"),
    });
    const alteredCompatibility = readGitCompatibility(altered.repository, altered.candidateSha,
      altered.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: altered.originSha }),
      deploySha: altered.candidateSha,
      ...alteredCompatibility,
    })).toThrow(/exact reviewed content binding/);
  }, 30_000);

  it("admits the GIN schema declaration from the live schema-applied origin 03f6450b", async () => {
    const liveOrigin = "03f6450b8cf9b4a6585e83f41807781c4655cf09";
    const schema = execFileSync("git", ["cat-file", "blob", "af08b5239cf74f1063fd495e21d597e31390a109"], { encoding: "utf8" });
    const aligned = await createTrainingSessionContextHandoffRepository({
      file: "prisma/schema.prisma",
      contents: schema,
      baseSha: liveOrigin,
    });
    const compatibility = readGitCompatibility(aligned.repository, aligned.candidateSha,
      aligned.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(aligned.originSha).toBe(liveOrigin);
    expect(compatibility.changedPathObjects).toMatchObject({
      "prisma/schema.prisma": {
        migrationOriginBlob: "dbbe9e8ef0ec884c4dc0155ee0eabfec66881f5f",
        deployBlob: "af08b5239cf74f1063fd495e21d597e31390a109",
      },
    });
    expect(evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: aligned.originSha }),
      deploySha: aligned.candidateSha,
      ...compatibility,
    }).action).toBe("write");
  }, 30_000);

  it("admits the exact reviewed schema declaration from the migrated V2 origin e06e62a6", async () => {
    const migratedOrigin = "e06e62a6f87ca8b2c385f4a2f71162ac11f038d9";
    const schema = execFileSync("git", ["cat-file", "blob", "af08b5239cf74f1063fd495e21d597e31390a109"], { encoding: "utf8" });
    const aligned = await createTrainingSessionContextHandoffRepository({
      file: "prisma/schema.prisma",
      contents: schema,
      baseSha: migratedOrigin,
    });
    const compatibility = readGitCompatibility(aligned.repository, aligned.candidateSha,
      aligned.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(aligned.originSha).toBe(migratedOrigin);
    expect(compatibility.changedPathObjects).toMatchObject({
      "prisma/schema.prisma": {
        migrationOriginBlob: "23a066f6f29d621e3cfeb4141703357fef2c67fd",
        deployBlob: "af08b5239cf74f1063fd495e21d597e31390a109",
      },
    });
    expect(evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: aligned.originSha }),
      deploySha: aligned.candidateSha,
      ...compatibility,
    }).action).toBe("write");

    const altered = await createTrainingSessionContextHandoffRepository({
      file: "prisma/schema.prisma",
      contents: schema.replace("trainingLocalDate_idx", "trainingLocalDate_bad"),
      baseSha: migratedOrigin,
    });
    const alteredCompatibility = readGitCompatibility(altered.repository, altered.candidateSha,
      altered.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: altered.originSha }),
      deploySha: altered.candidateSha,
      ...alteredCompatibility,
    })).toThrow(/exact reviewed content binding/);
  }, 30_000);

  it("admits only the exact blob-pinned wrist-curl and band-assisted pull-up image refresh", async () => {
    const baseSha = "cf0c1f34914b8300c0df3d882476f56146078e0a";
    const changes = {
      "src/app/training/exercise-images.ts": await readFile(path.join(process.cwd(), "src/app/training/exercise-images.ts")),
      "public/training/exercises/barbell-wrist-curl.svg": await readFile(path.join(process.cwd(), "public/training/exercises/barbell-wrist-curl.svg")),
      "public/training/exercises/band-assisted-pull-up.svg": await readFile(path.join(process.cwd(), "public/training/exercises/band-assisted-pull-up.svg")),
    };
    const candidate = await createTrainingSessionContextHandoffRepository({ changes, baseSha });
    const compatibility = readGitCompatibility(candidate.repository, candidate.candidateSha,
      candidate.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(compatibility.changedPathObjects).toMatchObject({
      "src/app/training/exercise-images.ts": {
        migrationOriginBlob: "b7bb17c23ae9a9c890c325e9a10296ea3d3d865c",
        deployBlob: "3faf61531086861905fadf8ccf2aaae33f9b2e92",
      },
      "public/training/exercises/barbell-wrist-curl.svg": {
        migrationOriginBlob: "cca7bd5f388f92fe59e074e2b38fb9db3c7b458e",
        deployBlob: "d2479608fe5d70cf13c64ee80ffdf1c4a3e26cfe",
      },
      "public/training/exercises/band-assisted-pull-up.svg": {
        migrationOriginBlob: "39d3e9ca6422ea718c2c9f5b9c597c11087752cb",
        deployBlob: "2a754dc49a1b93da23f1b2a68a97b4b111d0e171",
      },
    });
    expect(evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: candidate.originSha }),
      deploySha: candidate.candidateSha,
      ...compatibility,
    })).toMatchObject({ action: "write", marker: { state: "schema-applied" } });

    const tampered = await createTrainingSessionContextHandoffRepository({
      changes: { ...changes, "public/training/exercises/barbell-wrist-curl.svg": "<svg>different image</svg>" },
      baseSha,
    });
    const tamperedCompatibility = readGitCompatibility(tampered.repository, tampered.candidateSha,
      tampered.originSha, TRAINING_SESSION_CONTEXT_MANIFEST.id);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingSessionContextMarkerText({ releaseSha: tampered.originSha }),
      deploySha: tampered.candidateSha,
      ...tamperedCompatibility,
    })).toThrow(/exact reviewed content binding/);
  }, 30_000);

  it("keeps the exact checked-in exercise image routing blob pinned across app-only changes", () => {
    const deploySha = currentTestSha();
    const routingBlob = execFileSync("git", ["rev-parse", `${deploySha}:src/app/training/exercise-images.ts`], { encoding: "utf8" }).trim();
    expect(routingBlob).toBe("81c318101cfd81fd825be2334cbc8169633c1409");
  });

  it("rejects an altered Training migration checksum at the declared origin", async () => {
    const migration = TRAINING_MUTATION_LEDGER_MANIFEST.migrations[0];
    const migrationPath = `prisma/migrations/${migration.name}/migration.sql`;
    const original = await readFile(path.join(process.cwd(), migrationPath), "utf8");
    const altered = await createTrainingMutationHandoffRepository({
      file: migrationPath,
      contents: `${original}\n-- altered release fixture\n`,
    });
    expect(() => readGitCompatibility(altered.repository, altered.candidateSha,
      altered.candidateSha, TRAINING_MUTATION_LEDGER_MANIFEST.id)).toThrow(/differs from its reviewed checksum/);
  }, 30_000);

  it("rejects a Training runtime change between migration and app SHA", async () => {
    const runtimePath = "src/modules/training/training.service.ts";
    const original = await readFile(path.join(process.cwd(), runtimePath), "utf8");
    const altered = await createTrainingMutationHandoffRepository({
      file: runtimePath,
      contents: `${original}\n// compatibility fixture\n`,
    });
    const compatibility = readGitCompatibility(altered.repository, altered.candidateSha,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    expect(compatibility.changedPaths).toContain(runtimePath);
    expect(() => evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: altered.candidateSha,
      ...compatibility,
    })).toThrow(/requires the app deploy SHA to equal the exact migration release SHA/);
  }, 30_000);

  it("rejects a V3 Training marker whose deploy SHA was changed", () => {
    const compatibility = readGitCompatibility(process.cwd(), TRAINING_MIGRATION_SHA,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    const plan = evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
    });
    const tampered = plan.bytes.toString("utf8").replace(
      `deploySha=${TRAINING_MIGRATION_SHA}`,
      `deploySha=${"e".repeat(40)}`,
    );
    expect(() => renderSchemaDeployTransition(tampered, "app-ready")).toThrow(/provenance is not admitted/);
  });

  it("rejects V3 Training provenance fields changed without changing the source marker digest", () => {
    const compatibility = readGitCompatibility(process.cwd(), TRAINING_MIGRATION_SHA,
      TRAINING_MIGRATION_SHA, TRAINING_MUTATION_LEDGER_MANIFEST.id);
    const plan = evaluateSchemaDeployHandoff({
      markerText: trainingMutationMarkerText(),
      deploySha: TRAINING_MIGRATION_SHA,
      ...compatibility,
    });
    const tamperedFields = [
      ["workflowRunId", "40123456791"],
      ["workflowRunAttempt", "2"],
      ["authorizationId", "training-migration-authorization-02"],
      ["lineageDigest", "c".repeat(64)],
    ];
    for (const [field, replacement] of tamperedFields) {
      const original = plan.bytes.toString("utf8");
      const prefix = `${field}=`;
      const tampered = original.replace(new RegExp(`^${field}=.*$`, "m"), `${prefix}${replacement}`);
      expect(tampered).not.toBe(original);
      expect(() => evaluateSchemaDeployHandoff({
        markerText: tampered,
        deploySha: TRAINING_MIGRATION_SHA,
        ...compatibility,
      })).toThrow(/provenance is malformed/);
    }
  });

  it.skipIf(process.platform === "win32")("writes once, replays the same candidate, and blocks a concurrent lock", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bodycast-schema-handoff-"));
    directories.push(directory);
    const markerPath = path.join(directory, "marker");
    const original = markerText();
    await writeFile(markerPath, original, { flag: "wx" });
    await expect(applySchemaDeployHandoff({
      markerPath, deploySha: DEPLOY_SHA, repo: process.cwd(),
      beforeRename: () => { throw new Error("interrupted before publish"); },
    })).rejects.toThrow(/interrupted before publish/);
    expect(await readFile(markerPath, "utf8")).toBe(original);
    const published = await applySchemaDeployHandoff({ markerPath, deploySha: DEPLOY_SHA, repo: process.cwd() });
    expect(published.action).toBe("write");
    expect(parseSchemaDeployMarker(await readFile(markerPath)).marker.deploySha).toBe(DEPLOY_SHA);
    const replay = await applySchemaDeployHandoff({ markerPath, deploySha: DEPLOY_SHA, repo: process.cwd() });
    expect(replay.action).toBe("replay");
    await writeFile(`${markerPath}.lock`, "", { flag: "wx" });
    await writeFile(markerPath, original);
    await expect(applySchemaDeployHandoff({ markerPath, deploySha: DEPLOY_SHA, repo: process.cwd() })).rejects.toThrow(/already active or interrupted/);
  });
});
