import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, copyFile, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile, symlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import net from "node:net";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  aggregateSuiteCases,
  assertAdditiveManifestExtension,
  assertApprovedMigrationInventory,
  assertApprovedV7BackfillEvidence,
  assertApprovedV7DeltaEvidence,
  APPROVED_V7_INVALIDATION_BACKFILL_MIGRATION,
  APPROVED_V7_MIGRATIONS,
  compareDatabaseClockOperationWindows,
  diffJson,
  hasAddedComparatorHarnessCases,
  parseComparatorArgs,
  projectPersistedStateForComparison,
  sortObservationsByCaseId,
  stableJson,
  validateManifest,
  validateResolvedPostgresImage,
} from "./comparator-core.mjs";
import { allocateLoopbackPort, capturePersistedState, waitForLoopbackPort, waitForPostgresConnection, withAttestedDatabase } from "./database-evidence.mjs";

const PASSWORD = "bodycast-refactor-test-only-password";
const TEST_SECRET = "bodycast-comparator-only-secret-never-for-deployment";
const PROCESS_TIMEOUT_MS = 45 * 60 * 1000;
const allocatedComparatorPorts = new Set();

function fail(message) {
  throw new Error(message);
}

function digestBytes(value) {
  return createHash("sha256").update(value).digest("hex");
}

function redact(value) {
  return String(value)
    .replaceAll(PASSWORD, "[REDACTED_TEST_PASSWORD]")
    .replaceAll(TEST_SECRET, "[REDACTED_TEST_SECRET]")
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[REDACTED_DATABASE_URL]");
}

function runProcess(program, args, { cwd, env, input, onStdout, timeoutMs = PROCESS_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout.push(Buffer.from(chunk));
      onStdout?.(chunk);
    });
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      const result = {
        code: code ?? -1,
        signal,
        timedOut,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      };
      if (timedOut) reject(Object.assign(new Error(`${program} timed out.`), { result }));
      else resolve(result);
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function runChecked(program, args, options = {}) {
  const result = await runProcess(program, args, options);
  if (result.code !== 0) {
    const detail = redact(result.stderr.toString("utf8").slice(-4000));
    fail(`${program} failed with exit ${result.code}${result.signal ? ` (${result.signal})` : ""}.${detail ? `\n${detail}` : ""}`);
  }
  return result;
}

async function runLogged(program, args, { logPath, label, ...options }) {
  let result;
  let error;
  try {
    result = await runProcess(program, args, options);
  } catch (caught) {
    error = caught;
    result = caught.result;
    if (!result) throw caught;
  }
  const command = redact([program, ...args].join(" "));
  const logText = [
    `# ${label}`,
    `# cwd: ${options.cwd ?? process.cwd()}`,
    `# command: ${command}`,
    `# exit: ${result.code}${result.signal ? ` signal=${result.signal}` : ""}${result.timedOut ? " timeout=true" : ""}`,
    "--- stdout ---",
    redact(result.stdout.toString("utf8")),
    "--- stderr ---",
    redact(result.stderr.toString("utf8")),
  ].join("\n");
  await writeFile(logPath, logText, { encoding: "utf8", flag: "wx" });
  if (error) throw error;
  if (result.code !== 0) {
    fail(`${label} failed with exit ${result.code}; see ${logPath}`);
  }
  return { result, command: [program, ...args] };
}

function integrationProgress(label) {
  let pending = "";
  const syntheticMilestones = new Map([
    ["synthetic-bodyweight-http-reproduction", "bodyweight API capture"],
    ["synthetic-resistance-band-http-reproduction", "resistance-band API capture"],
    ["synthetic-active-programless-http-reproduction", "active-session API capture"],
  ]);
  return (chunk) => {
    const lines = (pending + chunk.toString("utf8")).split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const plain = line.replace(/\u001b\[[0-9;]*m/g, "");
      const match = plain.match(/^\s*✓\s+(tests\/integration\/[^\s>]+\.test\.[A-Za-z0-9]+)\s*>/);
      if (match) process.stdout.write(`[${label}] ${path.basename(match[1])}\n`);
      for (const [marker, description] of syntheticMilestones) {
        if (plain.includes(marker)) process.stdout.write(`[${label}] reached ${description}\n`);
      }
    }
  };
}

async function runToFile(program, args, { cwd, env, outputPath, timeoutMs = PROCESS_TIMEOUT_MS } = {}) {
  const child = spawn(program, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const file = createWriteStream(outputPath, { flags: "wx" });
  const stderr = [];
  child.stdout.pipe(file);
  child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
  const result = await new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, signal, timedOut });
    });
  });
  await new Promise((resolve, reject) => {
    file.once("error", reject);
    file.end(resolve);
  });
  if (result.timedOut || result.code !== 0) {
    const detail = redact(Buffer.concat(stderr).toString("utf8").slice(-4000));
    fail(`${program} stream failed with exit ${result.code}${detail ? `: ${detail}` : ""}`);
  }
}

async function runFromFile(program, args, { inputPath, cwd, env, timeoutMs = PROCESS_TIMEOUT_MS } = {}) {
  const child = spawn(program, args, { cwd, env, stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  const stream = (await import("node:fs")).createReadStream(inputPath);
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
  stream.pipe(child.stdin);
  const result = await new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      stream.destroy();
    }, timeoutMs);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, signal, timedOut });
    });
    stream.once("error", reject);
  });
  if (result.timedOut || result.code !== 0) {
    const detail = redact(Buffer.concat(stderr).toString("utf8").slice(-4000));
    fail(`${program} restore failed with exit ${result.code}${detail ? `: ${detail}` : ""}`);
  }
}

async function writeJson(target, value) {
  await writeFile(target, `${stableJson(value)}\n`, { encoding: "utf8", flag: "wx" });
}

async function readJson(target) {
  return JSON.parse(await readFile(target, "utf8"));
}

async function git(root, args) {
  const result = await runChecked("git", args, { cwd: root, timeoutMs: 120_000 });
  return result.stdout.toString("utf8").trim();
}

async function gitExists(root, expression) {
  const result = await runProcess("git", ["cat-file", "-e", expression], { cwd: root, timeoutMs: 30_000 });
  return result.code === 0;
}

async function shaForFile(file) {
  return digestBytes(await readFile(file));
}

async function migrationInventory(repository) {
  const root = path.join(repository, "prisma", "migrations");
  const entries = await readdir(root, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
  if (directories.length === 0 || directories.some((name) => !/^\d{14}_[a-z0-9_]+$/.test(name))) {
    fail("Migration directory inventory is empty or malformed.");
  }
  const migrations = [];
  for (const name of directories) {
    const migrationPath = path.join(root, name, "migration.sql");
    migrations.push({ name, checksum: await shaForFile(migrationPath) });
  }
  return {
    migrations,
    digest: digestBytes(migrations.map(({ name, checksum }) => `${name}\t${checksum}\n`).join("")),
  };
}

function isWithin(parent, target) {
  const relative = path.relative(parent, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function assertPortAvailable(host, port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", () => reject(new Error(`Comparator endpoint ${host}:${port} is already occupied.`)));
    server.listen(port, host, () => server.close((error) => error ? reject(error) : resolve(undefined)));
  });
}

async function allocateUnboundDatabaseTarget(target) {
  const runtimeTarget = { ...target, port: await allocateLoopbackPort(allocatedComparatorPorts) };
  await assertPortAvailable(runtimeTarget.host, runtimeTarget.port);
  return runtimeTarget;
}

function databaseUrl(target) {
  return `postgresql://${encodeURIComponent(target.role)}:${encodeURIComponent(PASSWORD)}@${target.host}:${target.port}/${encodeURIComponent(target.database)}`;
}

async function dockerJson(args, cwd) {
  const result = await runChecked("docker", args, { cwd, timeoutMs: 60_000 });
  try { return JSON.parse(result.stdout.toString("utf8").trim()); } catch { fail("Docker returned invalid JSON during comparator attestation."); }
}

async function verifyPinnedImage(root, image) {
  const details = await dockerJson(["image", "inspect", "--format", "{{json .}}", image], root);
  const imageId = details.Id;
  const repoDigests = Array.isArray(details.RepoDigests) ? details.RepoDigests : [];
  validateResolvedPostgresImage(image, repoDigests);
  if (typeof imageId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(imageId)) {
    fail("Pinned PostgreSQL image digest is not present locally or did not resolve exactly.");
  }
  return { imageId, repoDigests };
}

async function inspectContainer(root, containerId, target, runId, image, imageId) {
  const details = await dockerJson(["inspect", containerId], root);
  const container = Array.isArray(details) ? details[0] : details;
  const mapping = container?.NetworkSettings?.Ports?.["5432/tcp"]?.[0];
  const networks = Object.values(container?.NetworkSettings?.Networks ?? {});
  const networkAddress = networks.map(({ IPAddress }) => IPAddress).find(Boolean);
  if (!container || container.Id !== containerId || !container.State?.Running
    || container.Image !== imageId || container.Config?.Image !== image
    || container.Config?.Labels?.["org.bodycast.refactor.run"] !== runId
    || container.Config?.Labels?.["org.bodycast.refactor.database"] !== target.database
    || container.Config?.Labels?.["org.bodycast.refactor.role"] !== target.role
    || mapping?.HostIp !== target.host || mapping?.HostPort !== String(target.port)
    || !networkAddress) {
    fail("Comparator Docker container identity, pinned image, label, or loopback port binding failed.");
  }
  return {
    containerId: container.Id,
    imageId: container.Image,
    configuredImage: container.Config.Image,
    networkAddress,
    mappedHost: mapping.HostIp,
    mappedPort: Number(mapping.HostPort),
    name: container.Name,
    startedAt: container.State.StartedAt,
  };
}

async function startDatabase(root, target, image, imageId, runId, label) {
  const runtimeTarget = { ...target, port: await allocateLoopbackPort(allocatedComparatorPorts) };
  await assertPortAvailable(runtimeTarget.host, runtimeTarget.port);
  const name = `bodycast-refactor-${runId.slice(0, 8)}-${label}`.toLowerCase();
  const args = [
    "run", "--detach", "--name", name, "--stop-timeout", "10",
    "--label", `org.bodycast.refactor.run=${runId}`,
    "--label", `org.bodycast.refactor.database=${target.database}`,
    "--label", `org.bodycast.refactor.role=${target.role}`,
    "--publish", `${runtimeTarget.host}:${runtimeTarget.port}:5432`,
    "--env", `POSTGRES_DB=${runtimeTarget.database}`,
    "--env", `POSTGRES_USER=${runtimeTarget.role}`,
    "--env", `POSTGRES_PASSWORD=${PASSWORD}`,
    "--health-cmd", `pg_isready -U ${runtimeTarget.role} -d ${runtimeTarget.database}`,
    "--health-interval", "2s", "--health-timeout", "2s", "--health-retries", "30",
    image, "postgres", "-c", "timezone=UTC", "-c", "log_timezone=UTC",
  ];
  const result = await runChecked("docker", args, { cwd: root, timeoutMs: 120_000 });
  const containerId = result.stdout.toString("utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(containerId)) fail("Docker did not return a full container ID.");
  try {
    const inspected = await inspectContainer(root, containerId, runtimeTarget, runId, image, imageId);
    const deadline = performance.now() + 90_000;
    while (performance.now() < deadline) {
      const ready = await runProcess("docker", ["exec", containerId, "pg_isready", "-U", target.role, "-d", target.database], {
        cwd: root,
        timeoutMs: 10_000,
      });
      if (ready.code === 0) {
        await waitForLoopbackPort(runtimeTarget.host, runtimeTarget.port);
        return { container: { ...inspected, readiness: "ready" }, target: runtimeTarget };
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const logs = await runProcess("docker", ["logs", containerId], { cwd: root, timeoutMs: 30_000 });
    fail(`Comparator PostgreSQL did not become ready: ${redact(logs.stdout.toString("utf8")).slice(-3000)}`);
  } catch (error) {
    const current = await dockerJson(["inspect", containerId], root).catch(() => null);
    const owned = Array.isArray(current) ? current[0] : current;
    if (owned?.Id === containerId && owned.Config?.Labels?.["org.bodycast.refactor.run"] === runId) {
      await runProcess("docker", ["stop", "--time", "5", containerId], { cwd: root, timeoutMs: 30_000 }).catch(() => undefined);
      await runProcess("docker", ["rm", containerId], { cwd: root, timeoutMs: 30_000 }).catch(() => undefined);
    }
    throw error;
  }
}

async function stopDatabase(root, container, runId) {
  if (!container) return;
  const current = await dockerJson(["inspect", container.containerId], root).catch(() => null);
  const inspected = Array.isArray(current) ? current[0] : current;
  if (!inspected) return;
  if (inspected.Id !== container.containerId
    || inspected.Config?.Labels?.["org.bodycast.refactor.run"] !== runId) {
    fail("Refusing to stop a Docker container not owned by this exact comparator run.");
  }
  if (inspected.State?.Running) {
    await runChecked("docker", ["stop", "--time", "10", container.containerId], { cwd: root, timeoutMs: 30_000 });
  }
  await runChecked("docker", ["rm", container.containerId], { cwd: root, timeoutMs: 30_000 });
}

async function runApprovedV7DeltaProbe({ root, target, container }) {
  const fixedTime = "2026-01-01 00:00:00+00";
  const fixedTimestamp = "2026-01-01 00:00:00";
  const lifecycleVersions = [
    "bodycast-physiology-v7-state-v3",
    "bodycast-v7-source-normalization-1",
    "bodycast-physiology-daily-runtime-v7-1",
    "bodycast-physiology-range-rebuild-v7-1",
    "bodycast-physiology-v7-rebuild-service-1",
  ];
  const lifecycleValues = lifecycleVersions.map((value) => `'${value}'`).join(", ");
  const resetLifecycle = `UPDATE public."PhysiologyV7Lifecycle"
    SET "staleFromDate" = '2100-01-01', "invalidationGeneration" = 0,
        "updatedAt" = TIMESTAMPTZ '${fixedTime}'
    WHERE "profileId" IN (1, 2, 3);
    TRUNCATE pg_temp.v7_lifecycle_baseline;
    INSERT INTO pg_temp.v7_lifecycle_baseline (profile_id, state, updated_at)
    SELECT "profileId", to_jsonb(lifecycle) - 'updatedAt', "updatedAt"
    FROM public."PhysiologyV7Lifecycle" AS lifecycle WHERE "profileId" IN (1, 2, 3);`;
  const dailyRow = (id, profileId, date, steps = "NULL") => `INSERT INTO public."DailyHealthData" (
    "id", "profileId", "date", "steps", "rawPayload", "createdAt", "updatedAt"
  ) VALUES (${id}, ${profileId}, '${date}', ${steps}, '{"fixture":"v7-approved-delta"}'::jsonb,
    TIMESTAMP '${fixedTimestamp}', TIMESTAMP '${fixedTimestamp}');`;
  const snapshotRow = (id, profileId, date, steps = "NULL") => `INSERT INTO public."HealthSyncSnapshot" (
    "id", "profileId", "date", "timezone", "steps", "rawPayload", "receivedAt"
  ) VALUES (${id}, ${profileId}, '${date}', 'UTC', ${steps}, '{"fixture":"v7-approved-delta"}'::jsonb,
    TIMESTAMPTZ '${fixedTime}');`;
  const workoutRow = (id, profileId, dailyHealthDataId, type = "Walk") => `INSERT INTO public."Workout" (
    "id", "profileId", "dailyHealthDataId", "sourceIdentity", "type", "startAt", "endAt", "createdAt", "updatedAt"
  ) VALUES (${id}, ${profileId}, ${dailyHealthDataId}, 'refactor:v7-approved-delta:${id}', '${type}',
    TIMESTAMP '2098-02-10 10:00:00', TIMESTAMP '2098-02-10 10:20:00',
    TIMESTAMP '${fixedTimestamp}', TIMESTAMP '${fixedTimestamp}');`;
  const sourceCases = [
    { caseId: "DailyHealthData.insert", kind: "DailyHealthData", operation: "insert", id: 900001, oldProfileId: null, newProfileId: 2, oldDate: null, newDate: "2098-02-03", setup: "", mutate: dailyRow(900001, 2, "2098-02-03") },
    { caseId: "DailyHealthData.update", kind: "DailyHealthData", operation: "update", id: 900002, oldProfileId: 2, newProfileId: 2, oldDate: "2098-02-04", newDate: "2098-02-04", setup: dailyRow(900002, 2, "2098-02-04"), mutate: `UPDATE public."DailyHealthData" SET "steps" = 100 WHERE "id" = 900002;` },
    { caseId: "DailyHealthData.delete", kind: "DailyHealthData", operation: "delete", id: 900003, oldProfileId: 2, newProfileId: null, oldDate: "2098-02-05", newDate: null, setup: dailyRow(900003, 2, "2098-02-05"), mutate: `DELETE FROM public."DailyHealthData" WHERE "id" = 900003;` },
    { caseId: "DailyHealthData.date-change", kind: "DailyHealthData", operation: "date-change", id: 900004, oldProfileId: 2, newProfileId: 2, oldDate: "2098-02-10", newDate: "2098-02-08", setup: dailyRow(900004, 2, "2098-02-10"), mutate: `UPDATE public."DailyHealthData" SET "date" = '2098-02-08' WHERE "id" = 900004;` },
    { caseId: "DailyHealthData.profile-reassignment", kind: "DailyHealthData", operation: "profile-reassignment", id: 900005, oldProfileId: 2, newProfileId: 3, oldDate: "2098-02-11", newDate: "2098-02-11", setup: dailyRow(900005, 2, "2098-02-11"), mutate: `UPDATE public."DailyHealthData" SET "profileId" = 3 WHERE "id" = 900005;` },
    { caseId: "HealthSyncSnapshot.insert", kind: "HealthSyncSnapshot", operation: "insert", id: 900006, oldProfileId: null, newProfileId: 2, oldDate: null, newDate: "2098-02-03", setup: "", mutate: snapshotRow(900006, 2, "2098-02-03") },
    { caseId: "HealthSyncSnapshot.update", kind: "HealthSyncSnapshot", operation: "update", id: 900007, oldProfileId: 2, newProfileId: 2, oldDate: "2098-02-04", newDate: "2098-02-04", setup: snapshotRow(900007, 2, "2098-02-04"), mutate: `UPDATE public."HealthSyncSnapshot" SET "steps" = 100 WHERE "id" = 900007;` },
    { caseId: "HealthSyncSnapshot.delete", kind: "HealthSyncSnapshot", operation: "delete", id: 900008, oldProfileId: 2, newProfileId: null, oldDate: "2098-02-05", newDate: null, setup: snapshotRow(900008, 2, "2098-02-05"), mutate: `DELETE FROM public."HealthSyncSnapshot" WHERE "id" = 900008;` },
    { caseId: "HealthSyncSnapshot.date-change", kind: "HealthSyncSnapshot", operation: "date-change", id: 900009, oldProfileId: 2, newProfileId: 2, oldDate: "2098-02-10", newDate: "2098-02-08", setup: snapshotRow(900009, 2, "2098-02-10"), mutate: `UPDATE public."HealthSyncSnapshot" SET "date" = '2098-02-08' WHERE "id" = 900009;` },
    { caseId: "HealthSyncSnapshot.profile-reassignment", kind: "HealthSyncSnapshot", operation: "profile-reassignment", id: 900010, oldProfileId: 2, newProfileId: 3, oldDate: "2098-02-10", newDate: "2098-02-10", setup: snapshotRow(900010, 2, "2098-02-10"), mutate: `UPDATE public."HealthSyncSnapshot" SET "profileId" = 3 WHERE "id" = 900010;` },
    { caseId: "Workout.insert", kind: "Workout", operation: "insert", id: 900011, oldProfileId: null, newProfileId: 2, oldDate: null, newDate: "2098-02-06", setup: dailyRow(900101, 2, "2098-02-06"), mutate: workoutRow(900011, 2, 900101) },
    { caseId: "Workout.update", kind: "Workout", operation: "update", id: 900012, oldProfileId: 2, newProfileId: 2, oldDate: "2098-02-07", newDate: "2098-02-07", setup: `${dailyRow(900102, 2, "2098-02-07")}\n${workoutRow(900012, 2, 900102)}`, mutate: `UPDATE public."Workout" SET "type" = 'Run' WHERE "id" = 900012;` },
    { caseId: "Workout.delete", kind: "Workout", operation: "delete", id: 900013, oldProfileId: 2, newProfileId: null, oldDate: "2098-02-09", newDate: null, setup: `${dailyRow(900103, 2, "2098-02-09")}\n${workoutRow(900013, 2, 900103)}`, mutate: `DELETE FROM public."Workout" WHERE "id" = 900013;` },
    { caseId: "Workout.date-change", kind: "Workout", operation: "date-change", id: 900014, oldProfileId: 2, newProfileId: 2, oldDate: "2098-02-12", newDate: "2098-02-13", setup: `${dailyRow(900104, 2, "2098-02-12")}\n${dailyRow(900105, 2, "2098-02-13")}\n${workoutRow(900014, 2, 900104)}`, mutate: `UPDATE public."Workout" SET "dailyHealthDataId" = 900105 WHERE "id" = 900014;` },
    { caseId: "Workout.profile-reassignment", kind: "Workout", operation: "profile-reassignment", id: 900015, oldProfileId: 2, newProfileId: 3, oldDate: "2098-02-14", newDate: "2098-02-14", setup: `${dailyRow(900106, 2, "2098-02-14")}\n${dailyRow(900107, 3, "2098-02-14")}\n${workoutRow(900015, 2, 900106)}`, mutate: `UPDATE public."Workout" SET "profileId" = 3, "dailyHealthDataId" = 900107 WHERE "id" = 900015;` },
  ];
  const evidenceSelect = (sourceCase) => {
    const { caseId, kind, operation, id, oldProfileId, newProfileId, oldDate, newDate } = sourceCase;
    const table = kind;
    const dateFor = (alias) => kind === "Workout"
      ? `(SELECT parent."date" FROM public."DailyHealthData" AS parent WHERE parent."id" = ${alias}."dailyHealthDataId" AND parent."profileId" = ${alias}."profileId")`
      : `${alias}."date"`;
    return `SELECT jsonb_build_object(
      'caseId', '${caseId}', 'kind', '${kind}', 'operation', '${operation}',
      'oldProfileId', ${oldProfileId === null ? "null" : oldProfileId}, 'newProfileId', ${newProfileId === null ? "null" : newProfileId},
      'oldDate', ${oldDate === null ? "null" : `'${oldDate}'`}, 'newDate', ${newDate === null ? "null" : `'${newDate}'`},
      'rawSourceBefore', (SELECT source FROM pg_temp.v7_source_baseline WHERE case_id = '${caseId}'),
      'rawSourceAfter', (SELECT to_jsonb(source) FROM public."${table}" AS source WHERE source."id" = ${id}),
      'sourceDateBefore', (SELECT source_date FROM pg_temp.v7_source_baseline WHERE case_id = '${caseId}'),
      'sourceDateAfter', (SELECT ${dateFor("source")} FROM public."${table}" AS source WHERE source."id" = ${id}),
      'profiles', (SELECT jsonb_agg(jsonb_build_object(
        'profileId', baseline.profile_id,
        'initial', jsonb_build_object('state', baseline.state, 'updatedAt', baseline.updated_at),
        'after', jsonb_build_object('state', to_jsonb(current) - 'updatedAt', 'updatedAtChanged', current."updatedAt" IS DISTINCT FROM baseline.updated_at)
      ) ORDER BY baseline.profile_id)
        FROM pg_temp.v7_lifecycle_baseline AS baseline
        JOIN public."PhysiologyV7Lifecycle" AS current ON current."profileId" = baseline.profile_id)
    )::text;`;
  };
  const sql = `
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public."Profile" WHERE "id" IN (2, 3))
    OR EXISTS (SELECT 1 FROM public."DailyHealthData" WHERE "id" BETWEEN 900001 AND 900107)
    OR EXISTS (SELECT 1 FROM public."HealthSyncSnapshot" WHERE "id" BETWEEN 900006 AND 900010)
    OR EXISTS (SELECT 1 FROM public."Workout" WHERE "id" BETWEEN 900011 AND 900015) THEN
    RAISE EXCEPTION 'V7 comparator fixture IDs are already present';
  END IF;
END $$;
INSERT INTO public."Profile" ("id", "createdAt", "updatedAt")
VALUES (2, TIMESTAMP '${fixedTimestamp}', TIMESTAMP '${fixedTimestamp}'),
       (3, TIMESTAMP '${fixedTimestamp}', TIMESTAMP '${fixedTimestamp}');
INSERT INTO public."PhysiologyV7Lifecycle" (
  "profileId", "staleFromDate", "invalidationGeneration", "stateVersion",
  "sourceNormalizationVersion", "dailyRuntimeVersion", "rangeRebuildVersion",
  "rebuildServiceVersion", "createdAt", "updatedAt"
) VALUES
  (1, '2100-01-01', 0, ${lifecycleValues}, TIMESTAMPTZ '${fixedTime}', TIMESTAMPTZ '${fixedTime}'),
  (2, '2100-01-01', 0, ${lifecycleValues}, TIMESTAMPTZ '${fixedTime}', TIMESTAMPTZ '${fixedTime}'),
  (3, '2100-01-01', 0, ${lifecycleValues}, TIMESTAMPTZ '${fixedTime}', TIMESTAMPTZ '${fixedTime}');
CREATE TEMP TABLE v7_lifecycle_baseline (
  profile_id INTEGER PRIMARY KEY, state JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL
) ON COMMIT DROP;
CREATE TEMP TABLE v7_source_baseline (
  case_id TEXT PRIMARY KEY, source JSONB, source_date VARCHAR(10)
) ON COMMIT DROP;

${sourceCases.map((sourceCase) => `${sourceCase.setup}
${resetLifecycle}
INSERT INTO pg_temp.v7_source_baseline (case_id, source, source_date)
SELECT '${sourceCase.caseId}', to_jsonb(source), ${sourceCase.oldProfileId === null ? "NULL" : sourceCase.kind === "Workout"
    ? `(SELECT parent."date" FROM public."DailyHealthData" AS parent WHERE parent."id" = source."dailyHealthDataId" AND parent."profileId" = source."profileId")`
    : `source."date"`}
FROM public."${sourceCase.kind}" AS source WHERE source."id" = ${sourceCase.id}
ON CONFLICT (case_id) DO UPDATE SET source = EXCLUDED.source, source_date = EXCLUDED.source_date;
${sourceCase.mutate}
${evidenceSelect(sourceCase)}`).join("\n")}
ROLLBACK;
`;
  const result = await runChecked("docker", [
    "exec", "-i", container.containerId,
    "psql", "--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "--set=ON_ERROR_STOP=1",
    "-U", target.role, "-d", target.database,
  ], { cwd: root, input: sql, timeoutMs: 120_000 });
  const records = result.stdout.toString("utf8").split(/\r?\n/).filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  if (records.length !== sourceCases.length) fail(`Approved V7 invalidation probe expected ${sourceCases.length} source records; found ${records.length}.`);
  return records.map((record) => ({
    ...record,
    rawFingerprints: {
      before: digestBytes(stableJson(record.rawSourceBefore)),
      after: digestBytes(stableJson(record.rawSourceAfter)),
    },
  }));
}

async function runApprovedV7BackfillProbe({ root, target, container, applyMigration }) {
  const migrationSql = await readFile(
    path.join(root, APPROVED_V7_INVALIDATION_BACKFILL_MIGRATION.path),
    "utf8",
  );
  const snapshot = (phase, includeTransactionTimestamp = false) => `SELECT jsonb_build_object(
    'phase', '${phase}',
    'results', (SELECT COALESCE(jsonb_agg(to_jsonb(v7) ORDER BY v7."id"), '[]'::jsonb)
      FROM public."PhysiologyV7DailyResult" AS v7 WHERE v7."profileId" IN (1, 2, 3)),
    'lifecycle', (SELECT COALESCE(jsonb_agg(to_jsonb(lifecycle) ORDER BY lifecycle."profileId"), '[]'::jsonb)
      FROM public."PhysiologyV7Lifecycle" AS lifecycle WHERE lifecycle."profileId" IN (1, 2, 3, 4)),
    'transactionTimestamp', ${includeTransactionTimestamp ? "to_jsonb(CURRENT_TIMESTAMP::timestamptz(3))" : "'null'::jsonb"},
    'rawSources', jsonb_build_object(
      'dailyHealthData', (SELECT COALESCE(jsonb_agg(to_jsonb(source) ORDER BY source."id"), '[]'::jsonb)
        FROM public."DailyHealthData" AS source WHERE source."profileId" IN (1, 2, 3, 4)),
      'healthSyncSnapshots', (SELECT COALESCE(jsonb_agg(to_jsonb(source) ORDER BY source."id"), '[]'::jsonb)
        FROM public."HealthSyncSnapshot" AS source WHERE source."profileId" IN (1, 2, 3, 4)),
      'workouts', (SELECT COALESCE(jsonb_agg(to_jsonb(source) ORDER BY source."id"), '[]'::jsonb)
        FROM public."Workout" AS source WHERE source."profileId" IN (1, 2, 3, 4))
    )
  )::text;`;
  const fixedTimestamp = "2026-01-01 00:00:00+00";
  const resultVersions = [
    "bodycast-physiology-v7-state-v3",
    "bodycast-physiology-daily-runtime-v7-1",
    "bodycast-physiology-range-rebuild-v7-1",
    "bodycast-physiology-v7-rebuild-service-1",
    "bodycast-v7-source-normalization-1",
  ];
  const resultValues = [
    [990000, 1, "2097-02-01", "7".repeat(64), "8".repeat(64), "9".repeat(64), { fixture: "v7-backfill", output: 0 }],
    [990001, 2, "2098-02-03", "a".repeat(64), "b".repeat(64), "c".repeat(64), { fixture: "v7-backfill", output: 1 }],
    [990002, 2, "2098-02-10", "d".repeat(64), "e".repeat(64), "f".repeat(64), { fixture: "v7-backfill", output: 2 }],
    [990003, 3, "2098-03-04", "1".repeat(64), "2".repeat(64), "3".repeat(64), { fixture: "v7-backfill", output: 3 }],
  ].map(([id, profileId, date, source, prior, fingerprint, result]) => `(
    ${id}, ${profileId}, '${date}', '${source}', '${prior}', '${fingerprint}',
    '${resultVersions[0]}', '${resultVersions[1]}', '${resultVersions[2]}', '${resultVersions[3]}', '${resultVersions[4]}',
    '${JSON.stringify(result)}'::jsonb, TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}'
  )`).join(",\n");
  const lifecycleValues = [
    "bodycast-physiology-v7-state-v3",
    "bodycast-v7-source-normalization-1",
    "bodycast-physiology-daily-runtime-v7-1",
    "bodycast-physiology-range-rebuild-v7-1",
    "bodycast-physiology-v7-rebuild-service-1",
  ];
  const sql = `
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public."Profile" WHERE "id" IN (2, 3, 4))
    OR EXISTS (SELECT 1 FROM public."PhysiologyV7DailyResult" WHERE "id" BETWEEN 990000 AND 990003)
    OR EXISTS (SELECT 1 FROM public."DailyHealthData" WHERE "id" = 990004)
    OR EXISTS (SELECT 1 FROM public."PhysiologyV7Lifecycle" WHERE "profileId" IN (1, 2, 3, 4)) THEN
    RAISE EXCEPTION 'V7 backfill comparator fixture identities are already present';
  END IF;
END $$;
INSERT INTO public."Profile" ("id", "createdAt", "updatedAt")
VALUES (2, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00'),
       (3, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00'),
       (4, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00');
INSERT INTO public."DailyHealthData" ("id", "profileId", "date", "rawPayload", "createdAt", "updatedAt")
VALUES (990004, 2, '2098-02-05', '{"fixture":"v7-backfill","raw":"preserve"}'::jsonb,
  TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00');
-- The separate source-routing probe covers this intentional trigger delta. Reset only the
-- lifecycle side effect of inserting this raw fixture so both migration snapshots start equal.
DELETE FROM public."PhysiologyV7Lifecycle" WHERE "profileId" IN (1, 2, 3, 4);
INSERT INTO public."PhysiologyV7DailyResult" (
  "id", "profileId", "date", "sourceFingerprint", "priorStateFingerprint", "resultFingerprint",
  "stateVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
  "sourceNormalizationVersion", "result", "computedAt", "createdAt", "updatedAt"
) VALUES ${resultValues};
INSERT INTO public."PhysiologyV7Lifecycle" (
  "profileId", "staleFromDate", "invalidationGeneration", "currentThroughDate",
  "productionPublishedGeneration", "unifiedPublishedGeneration", "stateVersion",
  "sourceNormalizationVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
  "createdAt", "updatedAt"
) VALUES (
  2, '2100-01-01', 4, '2098-02-28', 4, 4,
  '${lifecycleValues[0]}', '${lifecycleValues[1]}', '${lifecycleValues[2]}', '${lifecycleValues[3]}', '${lifecycleValues[4]}',
  TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}'
)
ON CONFLICT ("profileId") DO UPDATE SET
  "staleFromDate" = EXCLUDED."staleFromDate",
  "invalidationGeneration" = EXCLUDED."invalidationGeneration",
  "currentThroughDate" = EXCLUDED."currentThroughDate",
  "productionPublishedGeneration" = EXCLUDED."productionPublishedGeneration",
  "unifiedPublishedGeneration" = EXCLUDED."unifiedPublishedGeneration",
  "createdAt" = EXCLUDED."createdAt",
  "updatedAt" = EXCLUDED."updatedAt";
${snapshot("before")}
${applyMigration ? migrationSql : ""}
${snapshot("after", applyMigration)}
ROLLBACK;
`;
  const result = await runChecked("docker", [
    "exec", "-i", container.containerId,
    "psql", "--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "--set=ON_ERROR_STOP=1",
    "-U", target.role, "-d", target.database,
  ], { cwd: root, input: sql, timeoutMs: 120_000 });
  const records = result.stdout.toString("utf8").split(/\r?\n/).filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  if (records.length !== 2 || records[0].phase !== "before" || records[1].phase !== "after") {
    fail(`Approved V7 backfill probe expected two ordered snapshots; found ${records.length}.`);
  }
  const normalize = ({ phase, ...record }) => {
    if (phase !== "before" && phase !== "after") fail("Approved V7 backfill probe returned an unknown snapshot phase.");
    return {
      ...record,
      rawSourcesFingerprint: digestBytes(stableJson(record.rawSources)),
    };
  };
  return { before: normalize(records[0]), after: normalize(records[1]) };
}

async function attest(target, container) {
  const checkIdentity = () => withAttestedDatabase({
    databaseUrl: databaseUrl(target),
    expected: target,
    mode: "test",
    dockerIdentity: {
      ...container,
      imageDigest: container.configuredImage,
    },
  }, async (_client, identity) => identity);
  return waitForPostgresConnection(checkIdentity, {
    host: target.host,
    port: target.port,
  });
}

async function captureDatabase(target, container, manifest) {
  return withAttestedDatabase({
    databaseUrl: databaseUrl(target),
    expected: target,
    mode: "test",
    dockerIdentity: {
      ...container,
      imageDigest: container.configuredImage,
    },
  }, async (client, identity) => ({
    identity,
    persisted: await capturePersistedState(
      client,
      manifest.postgres.snapshotTables,
      manifest.postgres.databaseClockFields,
    ),
  }));
}

async function prepareLegacyTree(root, sha, evidenceDir) {
  const legacyRoot = path.join(evidenceDir, "bootstrap", "legacy-74");
  await mkdir(legacyRoot, { recursive: true });
  const archive = spawn("git", ["archive", "--format=tar", sha, "prisma/schema.prisma", "prisma/migrations"], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const tarPath = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const extract = spawn(tarPath, ["-xf", "-", "-C", legacyRoot], { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  const archiveErrors = [];
  const extractErrors = [];
  archive.stderr.on("data", (chunk) => archiveErrors.push(Buffer.from(chunk)));
  extract.stderr.on("data", (chunk) => extractErrors.push(Buffer.from(chunk)));
  archive.stdout.pipe(extract.stdin);
  const [archiveResult, extractResult] = await Promise.all([
    new Promise((resolve, reject) => {
      archive.once("error", reject);
      archive.once("close", (code, signal) => resolve({ code, signal }));
    }),
    new Promise((resolve, reject) => {
      extract.once("error", reject);
      extract.once("close", (code, signal) => resolve({ code, signal }));
    }),
  ]);
  if (archiveResult.code !== 0 || extractResult.code !== 0) {
    fail(`Could not extract the pinned legacy migration tree: ${redact(Buffer.concat([...archiveErrors, ...extractErrors]).toString("utf8"))}`);
  }
  const migrations = await migrationInventory(legacyRoot);
  if (migrations.migrations.length !== 74) fail("Pinned legacy migration archive must contain exactly 74 migrations.");
  return { root: legacyRoot, migrations, schema: path.join(legacyRoot, "prisma", "schema.prisma") };
}

async function seedProfileOne(root, target, container) {
  const before = await withAttestedDatabase({
    databaseUrl: databaseUrl(target), expected: target, mode: "test",
    dockerIdentity: { ...container, imageDigest: container.configuredImage },
  }, async (client) => {
    const rows = await client.$queryRawUnsafe('SELECT count(*)::int AS count FROM public."Profile"');
    return rows[0]?.count;
  });
  if (before !== 0) fail("Synthetic comparator bootstrap requires an empty Profile table before seeding.");
  const sql = [
    "BEGIN;",
    `INSERT INTO public."Profile" ("id", "sex", "dateOfBirth", "heightCm", "createdAt", "updatedAt") VALUES (1, 'female', DATE '1990-01-01', 170.00, TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00');`,
    `SELECT setval(pg_get_serial_sequence('public."Profile"', 'id'), 1, true);`,
    "COMMIT;",
  ].join("\n");
  await runChecked("docker", ["exec", "-i", container.containerId, "psql", "--no-psqlrc", "--quiet", "--set=ON_ERROR_STOP=1", "-U", target.role, "-d", target.database], {
    cwd: root,
    input: sql,
    timeoutMs: 120_000,
  });
  const verified = await withAttestedDatabase({
    databaseUrl: databaseUrl(target), expected: target, mode: "test",
    dockerIdentity: { ...container, imageDigest: container.configuredImage },
  }, async (client) => client.$queryRawUnsafe('SELECT "id", "createdAt"::text AS created_at FROM public."Profile" ORDER BY "id"'));
  if (verified.length !== 1 || Number(verified[0].id) !== 1 || !String(verified[0].created_at).startsWith("2026-01-01")) {
    fail("Deterministic Profile 1 fixture did not verify exactly.");
  }
}

async function createDatabaseTemplate({ root, beforeRepository, manifest, evidenceDir, runId, imageId }) {
  let target = manifest.postgres.before;
  let container;
  const legacy = await prepareLegacyTree(root, manifest.postgres.legacyMigrationBaselineSha, evidenceDir);
  try {
    const started = await startDatabase(root, target, manifest.postgres.image, imageId, runId, "template");
    container = started.container;
    target = started.target;
    const identityBeforeWrites = await attest(target, container);
    await writeJson(path.join(evidenceDir, "bootstrap", "template-identity-before-writes.json"), identityBeforeWrites);
    await attest(target, container);
    await runLogged(process.execPath, [
      path.join(beforeRepository, "node_modules", "prisma", "build", "index.js"),
      "migrate", "deploy", "--schema", legacy.schema,
    ], {
      cwd: beforeRepository,
      env: safeEnvironment(target),
      logPath: path.join(evidenceDir, "bootstrap", "legacy-migrate.log"),
      label: "Apply the exact pinned 74-migration baseline",
    });
    await seedProfileOne(root, target, container);
    await attest(target, container);
    await runLogged(process.execPath, [
      path.join(beforeRepository, "node_modules", "prisma", "build", "index.js"),
      "migrate", "deploy", "--schema", path.join(beforeRepository, "prisma", "schema.prisma"),
    ], {
      cwd: beforeRepository,
      env: safeEnvironment(target),
      logPath: path.join(evidenceDir, "bootstrap", "current-migrate.log"),
      label: "Apply the exact complete repository migration tree",
    });
    await runLogged(process.execPath, [path.join(beforeRepository, "scripts", "production-empty-install-ledger.mjs"), "--test"], {
      cwd: beforeRepository,
      env: safeEnvironment(target),
      logPath: path.join(evidenceDir, "bootstrap", "migration-ledger-verification.log"),
      label: "Verify exact migration checksums and empty synthetic raw sources",
    });
    const initialState = await captureDatabase(target, container, manifest);
    await writeJson(path.join(evidenceDir, "bootstrap", "template-initial-state.json"), initialState);
    const dumpPath = path.join(evidenceDir, "bootstrap", "frozen-postgres-fixture.dump");
    await runToFile("docker", ["exec", container.containerId, "pg_dump", "--format=custom", "--no-owner", "--no-acl", "-U", target.role, "-d", target.database], {
      cwd: root,
      outputPath: dumpPath,
    });
    const dumpStats = await stat(dumpPath);
    const dumpDigest = await shaForFile(dumpPath);
    await writeJson(path.join(evidenceDir, "bootstrap", "frozen-postgres-fixture.json"), {
      sha256: dumpDigest,
      bytes: dumpStats.size,
      baseSha: manifest.bootstrapBaseSha,
      legacyBaselineSha: manifest.postgres.legacyMigrationBaselineSha,
      legacyMigrationCount: legacy.migrations.migrations.length,
      legacyMigrationTreeSha256: legacy.migrations.digest,
      currentMigrationTreeSha256: (await migrationInventory(beforeRepository)).digest,
      profileFixture: { id: 1, sex: "female", dateOfBirth: "1990-01-01", heightCm: "170.00", createdAt: "2026-01-01T00:00:00.000Z" },
    });
    return { dumpPath, dumpDigest, initialState };
  } finally {
    await stopDatabase(root, container, runId);
  }
}

function safeEnvironment(target, extra = {}) {
  const keep = [
    "PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
    "APPDATA", "LOCALAPPDATA",
  ];
  const env = {};
  for (const key of keep) if (process.env[key] !== undefined) env[key] = process.env[key];
  const url = databaseUrl(target);
  Object.assign(env, {
    NODE_ENV: "test",
    TZ: "UTC",
    DATABASE_URL: url,
    BODYCAST_STAGE01_MODE: "test",
    BODYCAST_GLYCOGEN_TEST_DATABASE_URL: url,
    BODYCAST_RECOVERY_TEST_DATABASE_URL: url,
    IOS_SHORTCUT_API_KEY: "integration-test-secret",
    BETTER_AUTH_SECRET: TEST_SECRET,
    BETTER_AUTH_URL: "http://localhost:3000",
    AUTH_TRUSTED_PROXIES: "127.0.0.1/32",
    ...extra,
  });
  return env;
}

async function createDatabaseFromTemplate({ root, target, manifest, imageId, runId, label, dumpPath }) {
  const started = await startDatabase(root, target, manifest.postgres.image, imageId, runId, label);
  const container = started.container;
  target = started.target;
  try {
    const identityBeforeRestore = await attest(target, container);
    const targetDir = path.join(path.dirname(dumpPath), `${label}-identity-before-restore.json`);
    await writeJson(targetDir, identityBeforeRestore);
    await runFromFile("docker", [
      "exec", "-i", container.containerId, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl",
      "--role", target.role, "--username", target.role, "--dbname", target.database,
    ], { cwd: root, inputPath: dumpPath });
    const initial = await captureDatabase(target, container, manifest);
    return { container, initial, target };
  } catch (error) {
    await stopDatabase(root, container, runId).catch(() => undefined);
    throw error;
  }
}

async function readTestSummary(reportPath, label, repository, { allowFiltered = false } = {}) {
  const reportText = await readFile(reportPath, "utf8");
  const scrubbedText = redact(reportText);
  if (scrubbedText !== reportText) await writeFile(reportPath, scrubbedText, { encoding: "utf8" });
  const report = await readJson(reportPath);
  const suites = report.testResults;
  if (!Array.isArray(suites) || suites.length === 0 || !Number.isSafeInteger(report.numTotalTests) || report.numTotalTests <= 0) {
    fail(`${label} did not produce a non-empty Vitest JSON test report.`);
  }
  const tests = [];
  const files = [];
  for (const suite of suites) {
    if (!Array.isArray(suite.assertionResults)) fail(`${label} returned an unsupported Vitest report schema.`);
    const relative = path.relative(repository, suite.name).split(path.sep).join("/");
    files.push(relative);
    for (const test of suite.assertionResults) {
      tests.push({ file: relative, name: test.fullName, status: test.status });
    }
  }
  const allowedStatuses = allowFiltered ? ["passed", "skipped"] : ["passed"];
  if (tests.length !== report.numTotalTests || report.numFailedTests !== 0 || report.numTodoTests !== 0
    || tests.some(({ status }) => !allowedStatuses.includes(status))) {
    fail(`${label} contains failures, todos, or incomplete results.`);
  }
  if (allowFiltered && report.numPassedTests + report.numPendingTests !== report.numTotalTests) {
    fail(`${label} contains an unsupported pending result status.`);
  }
  if (!allowFiltered && report.numPendingTests !== 0) {
    fail(`${label} contains skipped or pending tests.`);
  }
  return {
    total: tests.length,
    passed: report.numPassedTests,
    filtered: report.numPendingTests,
    files: files.sort(),
    tests: tests.sort((a, b) => `${a.file}\0${a.name}`.localeCompare(`${b.file}\0${b.name}`)),
  };
}

async function runUnitSuites({ repository, target, manifest, evidenceDir, sideName, shimPath }) {
  const suiteResults = [];
  for (const suite of manifest.unitSuites) {
    const sideRoot = path.join(evidenceDir, sideName, "unit", suite.id);
    await mkdir(sideRoot, { recursive: true });
    const reportPath = path.join(sideRoot, "vitest-report.json");
    const capturePath = path.join(sideRoot, "observations.ndjson");
    await writeFile(capturePath, "", { encoding: "utf8", flag: "wx" });
    const runtimeTarget = await allocateUnboundDatabaseTarget(target);
    const env = safeEnvironment(runtimeTarget, {
      BODYCAST_REFACTOR_CAPTURE_FILE: capturePath,
      BODYCAST_REFACTOR_FIXED_TIME: manifest.determinism.clock,
      BODYCAST_REFACTOR_CLOCK_MODE: "frozen",
      BODYCAST_REFACTOR_RANDOM_SEED: manifest.determinism.randomSeed,
      NODE_OPTIONS: `--import=${pathToFileURL(shimPath).href}`,
    });
    const args = [
      path.join(repository, "node_modules", "vitest", "vitest.mjs"), "run",
      "--pool=forks", "--maxWorkers=1", "--minWorkers=1", "--reporter=json", `--outputFile=${reportPath}`,
      ...suite.paths,
    ];
    await runLogged(process.execPath, args, {
      cwd: repository,
      env,
      logPath: path.join(sideRoot, "test.log"),
      label: `${sideName} ${suite.id}`,
      timeoutMs: PROCESS_TIMEOUT_MS,
    });
    const cases = await readTestSummary(reportPath, `${sideName} ${suite.id}`, repository);
    if (stableJson(cases.files) !== stableJson([...suite.paths].sort())) {
      fail(`${sideName} frozen unit suite ${suite.id} did not execute every manifest path exactly once.`);
    }
    const observationLines = (await readFile(capturePath, "utf8")).split(/\r?\n/).filter(Boolean);
    const observations = sortObservationsByCaseId(observationLines.map((line) => JSON.parse(line)));
    const expectedIds = manifest.observations.filter(({ integrationSuiteId, path: observationPath }) => (
      integrationSuiteId === undefined && suite.paths.includes(observationPath)
    )).map(({ id }) => id).sort();
    const observedIds = observations.map(({ caseId }) => caseId).sort();
    if (stableJson(expectedIds) !== stableJson(observedIds)) {
      fail(`${sideName} ${suite.id} observation set is missing, duplicated, or contains extra cases.`);
    }
    await writeJson(path.join(sideRoot, "case-summary.json"), cases);
    await writeJson(path.join(sideRoot, "observations.json"), observations);
    suiteResults.push({ cases, observations });
  }

  const cases = {
    total: suiteResults.reduce((total, result) => total + result.cases.total, 0),
    passed: suiteResults.reduce((total, result) => total + result.cases.passed, 0),
    filtered: suiteResults.reduce((total, result) => total + result.cases.filtered, 0),
    files: suiteResults.flatMap((result) => result.cases.files).sort(),
    tests: suiteResults.flatMap((result) => result.cases.tests)
      .sort((left, right) => `${left.file}\0${left.name}`.localeCompare(`${right.file}\0${right.name}`)),
  };
  const observations = sortObservationsByCaseId(suiteResults.flatMap((result) => result.observations));
  const expectedIds = manifest.observations.filter(({ integrationSuiteId }) => integrationSuiteId === undefined)
    .map(({ id }) => id).sort();
  const observedIds = observations.map(({ caseId }) => caseId).sort();
  if (stableJson(expectedIds) !== stableJson(observedIds)) {
    fail(`${sideName} comparator observation set is missing, duplicated, or contains extra cases.`);
  }
  const sideRoot = path.join(evidenceDir, sideName, "unit");
  await writeJson(path.join(sideRoot, "case-summary.json"), cases);
  await writeJson(path.join(sideRoot, "observations.json"), observations);
  return { cases, observations };
}

async function runComparatorSelfTests({ root, manifest, evidenceDir, shimPath }) {
  const selfRoot = path.join(evidenceDir, "comparator-self-tests");
  await mkdir(selfRoot, { recursive: true });
  const reportPath = path.join(selfRoot, "vitest-report.json");
  const runtimeTarget = await allocateUnboundDatabaseTarget(manifest.postgres.before);
  const env = safeEnvironment(runtimeTarget, {
    BODYCAST_REFACTOR_FIXED_TIME: manifest.determinism.clock,
    BODYCAST_REFACTOR_CLOCK_MODE: "frozen",
    BODYCAST_REFACTOR_RANDOM_SEED: manifest.determinism.randomSeed,
    NODE_OPTIONS: `--import=${pathToFileURL(shimPath).href}`,
  });
  await runLogged(process.execPath, [
    path.join(root, "node_modules", "vitest", "vitest.mjs"), "run",
    "--pool=forks", "--maxWorkers=1", "--minWorkers=1", "--reporter=json", `--outputFile=${reportPath}`,
    "tests/refactor-comparator",
  ], {
    cwd: root,
    env,
    logPath: path.join(selfRoot, "test.log"),
    label: "Comparator parser, isolation, deterministic runtime, and negative sentinel tests",
  });
  const cases = await readTestSummary(reportPath, "Comparator self-tests", root);
  const databaseSafetyRoot = path.join(selfRoot, "database-safety");
  await mkdir(databaseSafetyRoot, { recursive: true });
  const databaseSafetyReportPath = path.join(databaseSafetyRoot, "vitest-report.json");
  await runLogged(process.execPath, [
    path.join(root, "node_modules", "vitest", "vitest.mjs"), "run",
    "--config", "vitest.integration.config.ts",
    "--pool=forks", "--maxWorkers=1", "--minWorkers=1", "--reporter=json",
    `--outputFile=${databaseSafetyReportPath}`,
    "tests/integration/database-safety.test.ts",
  ], {
    cwd: root,
    env,
    logPath: path.join(databaseSafetyRoot, "test.log"),
    label: "Comparator exact isolated database guard tests",
  });
  const databaseSafetyCases = await readTestSummary(
    databaseSafetyReportPath,
    "Comparator database-safety tests",
    root,
  );
  if (stableJson(databaseSafetyCases.files) !== stableJson(["tests/integration/database-safety.test.ts"])) {
    fail("Comparator database-safety self-test did not execute its exact required file.");
  }
  await writeJson(path.join(databaseSafetyRoot, "case-summary.json"), databaseSafetyCases);
  const combinedCases = {
    total: cases.total + databaseSafetyCases.total,
    passed: cases.passed + databaseSafetyCases.passed,
    filtered: cases.filtered + databaseSafetyCases.filtered,
    files: [...new Set([...cases.files, ...databaseSafetyCases.files])].sort(),
    tests: [...cases.tests, ...databaseSafetyCases.tests]
      .sort((left, right) => `${left.file}\0${left.name}`.localeCompare(`${right.file}\0${right.name}`)),
  };
  await writeJson(path.join(selfRoot, "case-summary.json"), combinedCases);
  return combinedCases;
}

async function runIntegrationSuite({ root, repository, target, manifest, suite, evidenceDir, sideName, shimPath, dumpPath, imageId, runId, authFixedTime, approvedMigration, runV7DeltaProbe, runV7BackfillProbe }) {
  const sideRoot = path.join(evidenceDir, sideName, "integration", suite.id);
  await mkdir(sideRoot, { recursive: true });
  const reportPath = path.join(sideRoot, "vitest-report.json");
  const capturePath = path.join(sideRoot, "observations.ndjson");
  await writeFile(capturePath, "", { encoding: "utf8", flag: "wx" });
  const { container, target: runtimeTarget } = await createDatabaseFromTemplate({
    root,
    target,
    manifest,
    imageId,
    runId,
    label: `${sideName}-${suite.id}`,
    dumpPath,
  });
  try {
    const env = safeEnvironment(runtimeTarget, {
      BODYCAST_COMPARATOR_SIDE: sideName,
      BODYCAST_REFACTOR_FIXED_TIME: suite.databaseProfile === "auth" ? authFixedTime : manifest.determinism.clock,
      BODYCAST_REFACTOR_CLOCK_MODE: suite.clockMode ?? "native",
      BODYCAST_REFACTOR_RANDOM_SEED: manifest.determinism.randomSeed,
      BODYCAST_REFACTOR_CAPTURE_FILE: capturePath,
      NODE_OPTIONS: `--import=${pathToFileURL(shimPath).href}`,
      ...(suite.authEnvironment ? { LEGACY_IOS_SHORTCUT_ENABLED: "true" } : {}),
    });
    if (approvedMigration && sideName === "after") {
      await runLogged(process.execPath, [
        path.join(repository, "node_modules", "prisma", "build", "index.js"),
        "migrate", "deploy", "--schema", path.join(repository, "prisma", "schema.prisma"),
      ], {
        cwd: repository,
        env: safeEnvironment(runtimeTarget),
        logPath: path.join(sideRoot, "approved-migration-deploy.log"),
        label: "Apply the exact owner-approved V7 invalidation migration to the isolated candidate database",
      });
    }
    const initialIdentity = await attest(runtimeTarget, container);
    const runtimeInitial = await captureDatabase(runtimeTarget, container, manifest);
    await writeJson(path.join(sideRoot, "database-identity-before-tests.json"), initialIdentity);
    await writeJson(path.join(sideRoot, "database-initial-state.json"), runtimeInitial);
    const approvedV7Delta = runV7DeltaProbe
      ? await runApprovedV7DeltaProbe({ root, target: runtimeTarget, container })
      : null;
    if (approvedV7Delta) {
      await writeJson(path.join(sideRoot, "approved-v7-invalidation-delta.json"), approvedV7Delta);
    }
    const approvedV7Backfill = runV7BackfillProbe
      ? await runApprovedV7BackfillProbe({ root, target: runtimeTarget, container, applyMigration: sideName === "after" })
      : null;
    if (approvedV7Backfill) {
      await writeJson(path.join(sideRoot, "approved-v7-invalidation-backfill.json"), approvedV7Backfill);
    }
    const args = [
      path.join(repository, "node_modules", "vitest", "vitest.mjs"), "run",
      "--config", "vitest.integration.config.ts", "--reporter=verbose",
      "--pool=forks", "--maxWorkers=1", "--minWorkers=1", "--reporter=json", `--outputFile=${reportPath}`,
      ...suite.args,
    ];
    await runLogged(process.execPath, args, {
      cwd: repository,
      env,
      logPath: path.join(sideRoot, "test.log"),
      label: `${sideName} ${suite.id}`,
      onStdout: integrationProgress(`${sideName} ${suite.id}`),
      timeoutMs: PROCESS_TIMEOUT_MS,
    });
    const cases = await readTestSummary(reportPath, `${sideName} ${suite.id}`, repository, { allowFiltered: true });
    const observationLines = (await readFile(capturePath, "utf8")).split(/\r?\n/).filter(Boolean);
    const observations = sortObservationsByCaseId(observationLines.map((line) => JSON.parse(line)));
    const expectedIds = manifest.observations.filter(({ integrationSuiteId }) => integrationSuiteId === suite.id)
      .map(({ id }) => id).sort();
    const observedIds = observations.map(({ caseId }) => caseId).sort();
    if (stableJson(expectedIds) !== stableJson(observedIds)) {
      fail(`${sideName} ${suite.id} integration observation set is missing, duplicated, or contains extra cases.`);
    }
    const finalState = await captureDatabase(runtimeTarget, container, manifest);
    await writeJson(path.join(sideRoot, "case-summary.json"), cases);
    await writeJson(path.join(sideRoot, "observations.json"), observations);
    await writeJson(path.join(sideRoot, "database-final-state.json"), finalState);
    return { cases, observations, initial: runtimeInitial, finalState, identity: initialIdentity, approvedV7Delta, approvedV7Backfill };
  } finally {
    await stopDatabase(root, container, runId);
  }
}

async function overlayFrozenTests(sourceRoot, destinationRoot, backupRoot) {
  const backup = [];
  async function overlayFile(relative) {
    const source = path.join(sourceRoot, relative);
    const destination = path.join(destinationRoot, relative);
    let previousExists = true;
    try {
      const previous = await lstat(destination);
      if (!previous.isFile()) fail(`Frozen test overlay target is not a regular file: ${relative}`);
    } catch (error) {
      if (error?.code === "ENOENT") previousExists = false;
      else throw error;
    }
    if (previousExists) {
      const backupPath = path.join(backupRoot, relative);
      await mkdir(path.dirname(backupPath), { recursive: true });
      await copyFile(destination, backupPath);
    }
    backup.push({ relative, previousExists });
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
  async function walk(sourceDirectory, relativeDirectory) {
    const entries = await readdir(sourceDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const relative = path.join(relativeDirectory, entry.name);
      const source = path.join(sourceDirectory, entry.name);
      const destination = path.join(destinationRoot, relative);
      if (entry.isDirectory()) {
        await walk(source, relative);
        continue;
      }
      if (!entry.isFile()) fail(`Frozen test overlay refuses non-file entry: ${relative}`);
      await overlayFile(relative);
    }
  }
  try {
    await walk(path.join(sourceRoot, "tests"), "tests");
    for (const relative of [
      "vitest.config.ts",
      "vitest.integration.config.ts",
      "tsconfig.json",
      "src/modules/training/testing/require-isolated-database.ts",
    ]) await overlayFile(relative);
    return backup;
  } catch (error) {
    try {
      await restoreOverlay(destinationRoot, backupRoot, backup);
    } catch (restoreError) {
      const originalMessage = error instanceof Error ? error.message : String(error);
      const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError);
      throw new Error(`Frozen test overlay failed and rollback failed; preserve scratch at ${destinationRoot}. Overlay: ${originalMessage}. Rollback: ${restoreMessage}.`, { cause: restoreError });
    }
    throw error;
  }
}

async function restoreOverlay(destinationRoot, backupRoot, entries) {
  for (const entry of [...entries].reverse()) {
    const destination = path.join(destinationRoot, entry.relative);
    if (entry.previousExists) {
      await copyFile(path.join(backupRoot, entry.relative), destination);
    } else {
      await rm(destination, { force: true });
    }
  }
}

async function ensureNodeModulesLink(repository, dependencyRoot) {
  const linkPath = path.join(repository, "node_modules");
  try {
    await lstat(linkPath);
    fail(`Temporary comparator worktree unexpectedly contains node_modules: ${repository}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  await access(dependencyRoot);
  await symlink(dependencyRoot, linkPath, process.platform === "win32" ? "junction" : "dir");
}

async function cleanupWorktree(root, repository, overlayEntries, backupRoot) {
  if (!repository) return;
  if (overlayEntries?.length) await restoreOverlay(repository, backupRoot, overlayEntries);
  const linkPath = path.join(repository, "node_modules");
  await rm(linkPath, { force: true, recursive: false }).catch(() => undefined);
  const status = await git(root, ["-C", repository, "status", "--porcelain=v1", "--untracked-files=all"]);
  if (status) fail(`Comparator scratch worktree is not clean after verification; preserving it at ${repository}: ${status}`);
  await git(root, ["worktree", "remove", repository]);
}

async function sourceTreeEvidence(repository) {
  const packageJson = JSON.parse(await readFile(path.join(repository, "package.json"), "utf8"));
  const packageLock = await shaForFile(path.join(repository, "package-lock.json"));
  const schemaSha = await shaForFile(path.join(repository, "prisma", "schema.prisma"));
  const migrations = await migrationInventory(repository);
  return {
    treeSha: await git(repository, ["rev-parse", "HEAD^{tree}"]),
    packageLockSha256: packageLock,
    dependencyManifest: {
      dependencies: packageJson.dependencies ?? {},
      devDependencies: packageJson.devDependencies ?? {},
      optionalDependencies: packageJson.optionalDependencies ?? {},
    },
    prismaSchemaSha256: schemaSha,
    migrations,
  };
}

async function writeRunMetadata({ root, evidenceDir, args, manifest, manifestText, sourceEvidence, harnessRoot, shimPath, runId, authFixedTime, manifestEvolution, approvedMigration }) {
  const commitEvidence = {};
  for (const [label, sha] of [["base", args.baseSha], ["candidate", args.candidateSha]]) {
    commitEvidence[label] = {
      sha,
      treeSha: await git(root, ["rev-parse", `${sha}^{tree}`]),
      parentShas: (await git(root, ["rev-list", "--parents", "-n", "1", sha])).split(" ").slice(1),
    };
  }
  const lockfileText = await readFile(path.join(root, "package-lock.json"));
  const evidence = {
    schemaVersion: 1,
    runId,
    createdAt: new Date().toISOString(),
    baseSha: args.baseSha,
    candidateSha: args.candidateSha,
    commits: commitEvidence,
    comparator: {
      scriptSha256: await shaForFile(path.join(root, "scripts", "refactor", "run-behavior-comparator.mjs")),
      coreSha256: await shaForFile(path.join(root, "scripts", "refactor", "comparator-core.mjs")),
      databaseEvidenceSha256: await shaForFile(path.join(root, "scripts", "refactor", "database-evidence.mjs")),
      deterministicRuntimeSha256: await shaForFile(shimPath),
      manifestSha256: digestBytes(manifestText),
      manifest,
      manifestEvolution,
      approvedMigration,
    },
    frozenHarness: {
      sha: harnessRoot === root ? args.candidateSha : await git(harnessRoot, ["rev-parse", "HEAD"]),
      treeSha: await git(harnessRoot, ["rev-parse", "HEAD^{tree}"]),
      sourceRepository: harnessRoot,
    },
    runtime: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      tz: "UTC",
      fixedClock: manifest.determinism.clock,
      authFixedClock: authFixedTime,
      randomSeedSha256: digestBytes(manifest.determinism.randomSeed),
      packageLockSha256: digestBytes(lockfileText),
    },
    beforeSource: sourceEvidence.before,
    candidateSource: sourceEvidence.candidate,
  };
  await writeJson(path.join(evidenceDir, "run-metadata.json"), evidence);
  return evidence;
}

function stableTestResults(left, right) {
  return stableJson(left) === stableJson(right);
}

function migrationLedgerWithoutApprovedDelta(persisted, sideName, migrations) {
  if (!Array.isArray(persisted?.migrationLedger)) fail(`${sideName} persisted migration ledger is missing.`);
  const matches = persisted.migrationLedger.filter(({ name }) => migrations.some((migration) => name === migration.name));
  if (sideName === "before") {
    if (matches.length !== 0) fail("Frozen base database unexpectedly contains an approved candidate migration.");
    return persisted.migrationLedger;
  }
  if (matches.length !== migrations.length) fail("Candidate database must contain exactly the approved migration set.");
  for (const migration of migrations) {
    const entry = matches.find(({ name }) => name === migration.name);
    const startedAt = Date.parse(entry?.started_at);
    const finishedAt = Date.parse(entry?.finished_at);
    if (!entry || entry.checksum !== migration.checksum || !Number.isFinite(startedAt) || !Number.isFinite(finishedAt)
      || finishedAt < startedAt || entry.rolled_back_at !== null
      || !Number.isInteger(entry.applied_steps_count) || entry.applied_steps_count < 1) {
      fail("Candidate migration ledger entry does not prove the exact approved migration was applied successfully.");
    }
  }
  return persisted.migrationLedger.filter(({ name }) => !migrations.some((migration) => name === migration.name));
}

function compareMigrationLedgerEvidence(before, candidate, migrations) {
  for (const [sideName, run] of [["before", before], ["after", candidate]]) {
    const initial = migrationLedgerWithoutApprovedDelta(run.initial.persisted, sideName, migrations);
    const final = migrationLedgerWithoutApprovedDelta(run.finalState.persisted, sideName, migrations);
    if (!stableTestResults(initial, final)) {
      fail(`${sideName} migration ledger changed while its integration suite ran.`);
    }
  }
  const beforeLedger = migrationLedgerWithoutApprovedDelta(before.initial.persisted, "before", migrations);
  const candidateLedger = migrationLedgerWithoutApprovedDelta(candidate.initial.persisted, "after", migrations);
  if (!stableTestResults(beforeLedger, candidateLedger)) {
    fail("Beyond the approved migration pair, frozen Prisma migration history differs between comparator sides.");
  }
  const applied = migrations.map((migration) => candidate.initial.persisted.migrationLedger.find(({ name }) => name === migration.name));
  return {
    frozenHistoryEqual: true,
    approvedCandidateEntries: applied.map(({ name, checksum, started_at, finished_at, applied_steps_count }) => ({
      name, checksum, started_at, finished_at, applied_steps_count,
    })),
  };
}

function persistedStateForComparison(persisted, sideName, migration) {
  if (!migration) return persisted;
  return {
    ...persisted,
    migrationLedger: migrationLedgerWithoutApprovedDelta(persisted, sideName, migration),
  };
}

async function preflight(args, root) {
  const top = await git(root, ["rev-parse", "--show-toplevel"]);
  if (path.resolve(top) !== path.resolve(root)) fail("Comparator must run from the task-owned repository root.");
  const head = await git(root, ["rev-parse", "HEAD"]);
  if (head !== args.candidateSha) fail("Candidate SHA must equal the exact current HEAD.");
  const dirty = await git(root, ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (dirty) fail("Comparator candidate worktree must be completely clean before running.");
  const baseExists = await gitExists(root, `${args.baseSha}^{commit}`);
  if (!baseExists) fail("Comparator base SHA is unavailable locally.");
  const ancestor = await runProcess("git", ["merge-base", "--is-ancestor", args.baseSha, args.candidateSha], { cwd: root, timeoutMs: 30_000 });
  if (ancestor.code !== 0) fail("Comparator base SHA must be an ancestor of candidate SHA.");
  const manifestExistsAtBase = await gitExists(root, `${args.baseSha}:${args.manifest}`);
  return { head, manifestExistsAtBase };
}

async function assertEvidenceLocation(root, evidenceDir) {
  if (await access(evidenceDir).then(() => true).catch(() => false)) {
    fail("Comparator evidence directory must be new; refusing to overwrite prior evidence.");
  }
  const parent = await realpath(path.dirname(evidenceDir));
  const commonDirText = await git(root, ["rev-parse", "--git-common-dir"]);
  const commonDir = path.resolve(root, commonDirText);
  const worktreeLines = (await git(root, ["worktree", "list", "--porcelain"])).split(/\r?\n/);
  const worktrees = worktreeLines.filter((line) => line.startsWith("worktree "))
    .map((line) => path.resolve(line.slice("worktree ".length)));
  if (isWithin(commonDir, parent) || isWithin(parent, commonDir)) {
    fail("Comparator evidence directory must be outside the shared Git metadata directory.");
  }
  for (const worktree of worktrees) {
    if (isWithin(worktree, parent) || isWithin(parent, worktree)) {
      fail("Comparator evidence directory must not overlap any existing Git worktree.");
    }
  }
}

async function main() {
  const args = parseComparatorArgs(process.argv.slice(2));
  const root = await git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  const preflightResult = await preflight(args, root);
  const manifestPath = path.resolve(root, args.manifest);
  if (!isWithin(root, manifestPath)) fail("Comparator manifest path escapes the repository root.");
  const manifestText = await readFile(manifestPath, "utf8");
  const manifest = validateManifest(JSON.parse(manifestText));
  let manifestEvolution = {
    additive: false,
    addedUnitSuites: [],
    addedIntegrationSuites: [],
    addedUnitPaths: [],
    addedIntegrationArgs: [],
    addedObservations: [],
    addedCaseGroups: [],
  };
  if (!preflightResult.manifestExistsAtBase && manifest.bootstrapBaseSha !== args.baseSha) {
    fail("A comparator harness absent at base can only bootstrap its exact frozen base SHA.");
  }
  if (preflightResult.manifestExistsAtBase) {
    const baseManifest = await git(root, ["show", `${args.baseSha}:${args.manifest}`]);
    manifestEvolution = assertAdditiveManifestExtension(JSON.parse(baseManifest), manifest);
  }

  const evidenceDir = path.resolve(args.evidenceDir);
  if (!path.isAbsolute(evidenceDir) || isWithin(root, evidenceDir)) fail("Evidence directory must be absolute and outside the repository/worktree.");
  const runId = digestBytes(`${process.pid}:${process.hrtime.bigint()}:${randomUUID()}`);
  const authFixedTime = new Date().toISOString();
  const baseWorktree = path.join(evidenceDir, "scratch", "base");
  const candidateWorktree = path.join(evidenceDir, "scratch", "candidate");
  const backups = path.join(evidenceDir, "scratch", "frozen-test-backups");
  await assertEvidenceLocation(root, evidenceDir);
  await mkdir(evidenceDir, { recursive: false });
  await mkdir(path.dirname(baseWorktree), { recursive: true });
  await mkdir(backups, { recursive: true });
  let baseAdded = false;
  let candidateAdded = false;
  let harnessAdded = false;
  let baseOverlay;
  let candidateOverlay;
  let verdict = "FAIL";
  let failure = null;

  try {
    await git(root, ["worktree", "add", "--detach", baseWorktree, args.baseSha]);
    baseAdded = true;
    await git(root, ["worktree", "add", "--detach", candidateWorktree, args.candidateSha]);
    candidateAdded = true;
    const baseEvidence = await sourceTreeEvidence(baseWorktree);
    const candidateEvidence = await sourceTreeEvidence(candidateWorktree);
    if (baseEvidence.packageLockSha256 !== candidateEvidence.packageLockSha256
      || stableJson(baseEvidence.dependencyManifest) !== stableJson(candidateEvidence.dependencyManifest)) {
      fail("Comparator requires the exact same installed dependency manifest and lockfile on both sides.");
    }
    if (baseEvidence.prismaSchemaSha256 !== candidateEvidence.prismaSchemaSha256) {
      fail("Comparator refuses Prisma schema changes in an architecture-only stage.");
    }
    let approvedMigration = null;
    if (stableJson(baseEvidence.migrations.migrations) !== stableJson(candidateEvidence.migrations.migrations)) {
      const candidateBlobs = Object.fromEntries(await Promise.all(APPROVED_V7_MIGRATIONS.map(async ({ path: migrationPath }) => [
        migrationPath,
        await git(root, ["rev-parse", `${args.candidateSha}:${migrationPath}`]).catch(() => ""),
      ])));
      approvedMigration = assertApprovedMigrationInventory(
        baseEvidence.migrations.migrations,
        candidateEvidence.migrations.migrations,
        candidateBlobs,
      );
    }
    const harnessRoot = path.join(evidenceDir, "scratch", "frozen-harness-source");
    const addsHarnessCases = hasAddedComparatorHarnessCases(manifestEvolution);
    await git(root, ["worktree", "add", "--detach", harnessRoot,
      preflightResult.manifestExistsAtBase && !addsHarnessCases ? args.baseSha : args.candidateSha]);
    harnessAdded = true;
    const harnessSource = path.join(evidenceDir, "scratch", "frozen-tests-source");
    await mkdir(harnessSource, { recursive: true });
    // Materialize the frozen tests from the exact harness tree; this source stays in the evidence directory.
    await copyTree(path.join(harnessRoot, "tests"), path.join(harnessSource, "tests"));
    for (const relative of ["vitest.config.ts", "vitest.integration.config.ts", "tsconfig.json"]) {
      await copyFile(path.join(harnessRoot, relative), path.join(harnessSource, relative));
    }
    const isolatedDatabaseGuard = "src/modules/training/testing/require-isolated-database.ts";
    // Keep only this test-only guard current on both sides so the frozen base can use an attested dynamic port.
    await mkdir(path.dirname(path.join(harnessSource, isolatedDatabaseGuard)), { recursive: true });
    await copyFile(path.join(candidateWorktree, isolatedDatabaseGuard), path.join(harnessSource, isolatedDatabaseGuard));
    const baseBackup = path.join(backups, "base");
    const candidateBackup = path.join(backups, "candidate");
    baseOverlay = await overlayFrozenTests(harnessSource, baseWorktree, baseBackup);
    candidateOverlay = await overlayFrozenTests(harnessSource, candidateWorktree, candidateBackup);
    const dependencyRoot = path.join(root, "node_modules");
    await ensureNodeModulesLink(baseWorktree, dependencyRoot);
    await ensureNodeModulesLink(candidateWorktree, dependencyRoot);
    const shimPath = path.join(root, "scripts", "refactor", "deterministic-runtime.mjs");
    const image = await verifyPinnedImage(root, manifest.postgres.image);
    const sourceEvidence = { before: baseEvidence, candidate: candidateEvidence };
    await writeRunMetadata({ root, evidenceDir, args, manifest, manifestText, sourceEvidence, harnessRoot, shimPath, runId, authFixedTime, manifestEvolution, approvedMigration });
    const comparatorSelfTests = await runComparatorSelfTests({ root, manifest, evidenceDir, shimPath });
    await writeJson(path.join(evidenceDir, "comparator-self-tests", "accepted.json"), {
      status: "PASS",
      total: comparatorSelfTests.total,
      testFiles: comparatorSelfTests.files,
    });

    const dump = await createDatabaseTemplate({
      root, beforeRepository: baseWorktree, manifest, evidenceDir, runId, imageId: image.imageId,
    });
    const dumpPath = dump.dumpPath;
    const unitBefore = await runUnitSuites({
      repository: baseWorktree,
      target: manifest.postgres.before,
      manifest,
      evidenceDir,
      sideName: "before",
      shimPath,
    });
    const unitAfter = await runUnitSuites({
      repository: candidateWorktree,
      target: manifest.postgres.after,
      manifest,
      evidenceDir,
      sideName: "after",
      shimPath,
    });
    const unitCaseEqual = stableTestResults(unitBefore.cases, unitAfter.cases);
    const observationDifferences = diffJson(unitBefore.observations, unitAfter.observations);
    await writeJson(path.join(evidenceDir, "unit-comparison.json"), {
      casesEqual: unitCaseEqual,
      observationsEqual: observationDifferences.length === 0,
      observationDifferences,
    });
    if (!unitCaseEqual) fail("Frozen unit test inventory/status differs between base and candidate.");
    if (observationDifferences.length > 0) fail("Frozen behavior observations differ between base and candidate.");

    const integrationResults = [];
    const beforeIntegrationRuns = [];
    const afterIntegrationRuns = [];
    for (const [suiteIndex, suite] of manifest.integrationSuites.entries()) {
      const profile = suite.databaseProfile === "auth" ? manifest.postgres.auth : manifest.postgres;
      const before = await runIntegrationSuite({
        root,
        repository: baseWorktree,
        target: profile.before,
        manifest,
        suite,
        evidenceDir,
        sideName: "before",
        shimPath,
        dumpPath,
        imageId: image.imageId,
        runId,
        authFixedTime,
        approvedMigration,
        runV7DeltaProbe: Boolean(approvedMigration && suiteIndex === 0),
        runV7BackfillProbe: Boolean(approvedMigration && suiteIndex === 0),
      });
      const after = await runIntegrationSuite({
        root,
        repository: candidateWorktree,
        target: profile.after,
        manifest,
        suite,
        evidenceDir,
        sideName: "after",
        shimPath,
        dumpPath,
        imageId: image.imageId,
        runId,
        authFixedTime,
        approvedMigration,
        runV7DeltaProbe: Boolean(approvedMigration && suiteIndex === 0),
        runV7BackfillProbe: Boolean(approvedMigration && suiteIndex === 0),
      });
      const caseEqual = stableTestResults(before.cases, after.cases);
      const integrationObservationDifferences = diffJson(before.observations, after.observations);
      const migrationLedger = approvedMigration
        ? compareMigrationLedgerEvidence(before, after, approvedMigration)
        : null;
      let approvedV7Delta = null;
      if (approvedMigration && suiteIndex === 0) {
        if (!before.approvedV7Delta || !after.approvedV7Delta) {
          fail("Approved V7 migration is missing its isolated PostgreSQL behavior-delta probe.");
        }
        approvedV7Delta = assertApprovedV7DeltaEvidence(before.approvedV7Delta, after.approvedV7Delta);
        await writeJson(path.join(evidenceDir, "approved-v7-invalidation-delta-comparison.json"), approvedV7Delta);
        if (!before.approvedV7Backfill || !after.approvedV7Backfill) {
          fail("Approved V7 migration pair is missing its isolated PostgreSQL backfill probe.");
        }
        const approvedV7Backfill = assertApprovedV7BackfillEvidence(
          before.approvedV7Backfill,
          after.approvedV7Backfill,
        );
        await writeJson(path.join(evidenceDir, "approved-v7-invalidation-backfill-comparison.json"), approvedV7Backfill);
      } else if (before.approvedV7Delta || after.approvedV7Delta || before.approvedV7Backfill || after.approvedV7Backfill) {
        fail("V7 delta probe ran outside its single designated integration suite.");
      }
      beforeIntegrationRuns.push({ suiteId: suite.id, cases: before.cases.tests });
      afterIntegrationRuns.push({ suiteId: suite.id, cases: after.cases.tests });
      const beforeInitialProjection = projectPersistedStateForComparison(
        persistedStateForComparison(before.initial.persisted, "before", approvedMigration),
        manifest.postgres.databaseClockFields,
      );
      const afterInitialProjection = projectPersistedStateForComparison(
        persistedStateForComparison(after.initial.persisted, "after", approvedMigration),
        manifest.postgres.databaseClockFields,
      );
      const beforeFinalProjection = projectPersistedStateForComparison(
        persistedStateForComparison(before.finalState.persisted, "before", approvedMigration),
        manifest.postgres.databaseClockFields,
      );
      const afterFinalProjection = projectPersistedStateForComparison(
        persistedStateForComparison(after.finalState.persisted, "after", approvedMigration),
        manifest.postgres.databaseClockFields,
      );
      const initialDifferences = diffJson(beforeInitialProjection.comparable, afterInitialProjection.comparable);
      const finalDifferences = diffJson(beforeFinalProjection.comparable, afterFinalProjection.comparable);
      const clockWindowComparison = compareDatabaseClockOperationWindows({
        before: {
          initialEvidence: beforeInitialProjection.clockEvidence,
          finalEvidence: beforeFinalProjection.clockEvidence,
          startAnchor: before.identity.operationAnchor,
          endAnchor: before.finalState.identity.operationAnchor,
        },
        after: {
          initialEvidence: afterInitialProjection.clockEvidence,
          finalEvidence: afterFinalProjection.clockEvidence,
          startAnchor: after.identity.operationAnchor,
          endAnchor: after.finalState.identity.operationAnchor,
        },
        databaseClockFields: manifest.postgres.databaseClockFields,
      });
      const beforeClockTransitions = clockWindowComparison.transitions.before;
      const afterClockTransitions = clockWindowComparison.transitions.after;
      const clockTransitionDifferences = diffJson(beforeClockTransitions, afterClockTransitions);
      const beforeClockColumnMetadata = {
        initial: before.initial.persisted.clockColumnMetadata,
        final: before.finalState.persisted.clockColumnMetadata,
      };
      const afterClockColumnMetadata = {
        initial: after.initial.persisted.clockColumnMetadata,
        final: after.finalState.persisted.clockColumnMetadata,
      };
      const clockColumnMetadataDifferences = diffJson(
        beforeClockColumnMetadata,
        afterClockColumnMetadata,
        "$.clockColumnMetadata",
      );
      const comparison = {
        suite: suite.id,
        casesEqual: caseEqual,
        observationsEqual: integrationObservationDifferences.length === 0,
        observationDifferences: integrationObservationDifferences,
        initialPersistedStateEqual: initialDifferences.length === 0,
        finalPersistedStateEqual: finalDifferences.length === 0,
        databaseClockTransitionsEqual: clockTransitionDifferences.length === 0,
        databaseClockOperationWindowEqual: clockWindowComparison.equal,
        databaseClockColumnMetadataEqual: clockColumnMetadataDifferences.length === 0,
        approvedMigration: migrationLedger,
        approvedV7BehaviorDelta: approvedV7Delta,
        persistedStatePolicy: "All non-clock state is exact. Configured database-clock fields retain raw values, exact initial/unchanged history, column metadata and per-side operation-window offsets; created/updated values must fall inside each window and preserve transition status and cross-row order/ties. When present, only the exact owner-approved V7 migration ledger row is normalized after its checksum, successful state, and unchanged frozen ledger history are verified. No Auth-suite lifecycle rows are normalized; both sides must clean up to their exact initial persisted state.",
        initialIdentityValid: true,
        finalIdentityValid: true,
        initialDifferences,
        finalDifferences,
        databaseClockTransitionDifferences: clockTransitionDifferences,
        databaseClockOperationWindowDifferences: clockWindowComparison.differences,
        databaseClockOperationWindowDetail: {
          initialValueDifferences: clockWindowComparison.initialValueDifferences,
          transitionDifferences: clockWindowComparison.transitionDifferences,
          unchangedValueDifferences: clockWindowComparison.unchangedValueDifferences,
          eventOrderingDifferences: clockWindowComparison.eventOrderingDifferences,
          transitions: clockWindowComparison.transitions,
          evidence: clockWindowComparison.evidence,
        },
        databaseClockColumnMetadataDifferences: clockColumnMetadataDifferences,
        databaseClockColumnMetadata: {
          before: beforeClockColumnMetadata,
          after: afterClockColumnMetadata,
        },
        databaseClockFields: {
          initial: {
            before: beforeInitialProjection.clockEvidence,
            after: afterInitialProjection.clockEvidence,
          },
          final: {
            before: beforeFinalProjection.clockEvidence,
            after: afterFinalProjection.clockEvidence,
          },
          transitions: {
            before: beforeClockTransitions,
            after: afterClockTransitions,
          },
        },
      };
      const comparisonRoot = path.join(evidenceDir, "integration-comparisons");
      await mkdir(comparisonRoot, { recursive: true });
      await writeJson(path.join(comparisonRoot, `${suite.id}.json`), comparison);
      integrationResults.push(comparison);
      if (!caseEqual || integrationObservationDifferences.length > 0 || initialDifferences.length > 0
        || finalDifferences.length > 0 || clockTransitionDifferences.length > 0
        || !clockWindowComparison.equal || clockColumnMetadataDifferences.length > 0) {
        fail(`Frozen integration suite ${suite.id} differs between base and candidate.`);
      }
    }
    const beforeIntegrationCoverage = aggregateSuiteCases(beforeIntegrationRuns);
    const afterIntegrationCoverage = aggregateSuiteCases(afterIntegrationRuns);
    if (!stableTestResults(beforeIntegrationCoverage, afterIntegrationCoverage)) {
      fail("Required integration test execution coverage differs between base and candidate.");
    }
    await writeJson(path.join(evidenceDir, "integration-case-coverage.json"), {
      allRequiredCasesExecuted: true,
      caseCount: beforeIntegrationCoverage.length,
      before: beforeIntegrationCoverage,
      after: afterIntegrationCoverage,
    });

    const combined = {
      schemaVersion: 1,
      baseSha: args.baseSha,
      candidateSha: args.candidateSha,
      pass: true,
      unit: { cases: unitCaseEqual, observations: observationDifferences.length === 0 },
      integration: integrationResults,
      integrationCaseCount: beforeIntegrationCoverage.length,
      postgres: {
        image: manifest.postgres.image,
        migrationTreeSha256: baseEvidence.migrations.digest,
        fixtureDumpSha256: dump.dumpDigest,
      },
    };
    await writeJson(path.join(evidenceDir, "comparison-summary.json"), combined);
    verdict = "PASS";
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    await writeJson(path.join(evidenceDir, "failure.json"), {
      schemaVersion: 1,
      baseSha: args.baseSha,
      candidateSha: args.candidateSha,
      status: "FAIL",
      reason: redact(failure),
    }).catch(() => undefined);
    throw error;
  } finally {
    let cleanupFailure = null;
    for (const [repository, entries, backupRoot, added] of [
      [candidateWorktree, candidateOverlay, path.join(backups, "candidate"), candidateAdded],
      [baseWorktree, baseOverlay, path.join(backups, "base"), baseAdded],
    ]) {
      if (!added) continue;
      try { await cleanupWorktree(root, repository, entries, backupRoot); } catch (error) { cleanupFailure ??= error; }
    }
    const harnessRoot = path.join(evidenceDir, "scratch", "frozen-harness-source");
    if (harnessAdded) {
      try { await git(root, ["worktree", "remove", harnessRoot]); } catch (error) { cleanupFailure ??= error; }
    }
    if (cleanupFailure) {
      verdict = "FAIL";
      failure = `Comparator scratch cleanup failed: ${cleanupFailure instanceof Error ? cleanupFailure.message : String(cleanupFailure)}`;
    }
    await writeJson(path.join(evidenceDir, "verdict.json"), {
      schemaVersion: 1,
      status: verdict,
      baseSha: args.baseSha,
      candidateSha: args.candidateSha,
      failure: failure ? redact(failure) : null,
    }).catch(() => undefined);
    if (cleanupFailure) throw cleanupFailure;
  }
}

async function copyTree(sourceRoot, destinationRoot) {
  await mkdir(destinationRoot, { recursive: true });
  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    const source = path.join(sourceRoot, entry.name);
    const destination = path.join(destinationRoot, entry.name);
    if (entry.isDirectory()) await copyTree(source, destination);
    else if (entry.isFile()) {
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(source, destination);
    } else fail(`Comparator harness contains unsupported file type: ${source}`);
  }
}

main().catch((error) => {
  process.stderr.write(`${redact(error instanceof Error ? error.stack ?? error.message : error)}\n`);
  process.exitCode = 1;
});
