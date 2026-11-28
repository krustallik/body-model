import { createInterface } from "node:readline";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { verifyUnifiedV4ReadyForTraffic } from "@/modules/model-episodes/unified-rollout-v4.service";
import { isUnifiedGenerationCurrentV1 } from "@/modules/model-episodes/publication-generation-v1";
import { UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION } from "@/model/unified-experimental-physiology-v1/contracts";
function profileIdArg(): number | null {
  const index = process.argv.indexOf("--profile-id");
  if (index < 0) return null;
  const value = Number(process.argv[index + 1]);
  if (!Number.isInteger(value) || value! <= 0) throw new Error("--profile-id must be a positive integer.");
  return value!;
}

const holdCurrentnessFence = process.argv.includes("--hold-currentness-fence");
const preTrainingMigration = process.argv.includes("--pre-training-migration");
const assertPrismaDatabaseIdentity = process.argv.includes("--assert-prisma-database-identity");
const requestedProfileId = profileIdArg();
if (!assertPrismaDatabaseIdentity && requestedProfileId === null) {
  throw new Error("Usage: node unified-v4-traffic-check.mjs --profile-id <positive integer>");
}
const waitTrainingRefreshCurrent = process.argv.includes("--wait-training-refresh-current");
const waitTrainingRefreshGenerations = process.argv.includes("--wait-training-refresh-generations");
const ownerAuthorizedActiveEnergyConvergence = process.argv.includes("--owner-authorized-active-energy-convergence");
const expectedPrismaDatabaseIdentity = process.env.BODYCAST_EXPECTED_PRISMA_DB_IDENTITY ?? null;
if (ownerAuthorizedActiveEnergyConvergence
  && (requestedProfileId !== 1 || holdCurrentnessFence || preTrainingMigration || assertPrismaDatabaseIdentity
    || waitTrainingRefreshCurrent || waitTrainingRefreshGenerations
    || !expectedPrismaDatabaseIdentity)) {
  throw new Error("Owner-authorized Active Energy convergence is restricted to a standalone migration-free profile 1 refresh with an exact Prisma database identity.");
}
if (waitTrainingRefreshCurrent && waitTrainingRefreshGenerations) {
  throw new Error("Choose either the strict currentness wait or the generation-only Training/Health wait.");
}
if (assertPrismaDatabaseIdentity
  && (holdCurrentnessFence || waitTrainingRefreshCurrent
    || waitTrainingRefreshGenerations || preTrainingMigration)) {
  throw new Error("Prisma database identity assertion must run as a standalone read-only check.");
}
if ((waitTrainingRefreshCurrent || waitTrainingRefreshGenerations)
  && (holdCurrentnessFence || preTrainingMigration || requestedProfileId !== 1)) {
  throw new Error("Training refresh generation wait is restricted to standalone production profile 1 evidence.");
}
if ((assertPrismaDatabaseIdentity || waitTrainingRefreshCurrent
  || waitTrainingRefreshGenerations)
  && !expectedPrismaDatabaseIdentity) {
  throw new Error("Migration-free production checks require the exact Prisma database identity captured from bodycast-db-prod.");
}
if (holdCurrentnessFence && preTrainingMigration) {
  throw new Error("A held serve fence cannot skip the durable Training refresh queue.");
}

async function readPrismaDatabaseIdentity(client: typeof prisma): Promise<string> {
  const rows = await client.$queryRaw<Array<{
    database: string;
    databaseOid: string;
    clusterSystemIdentifier: string;
    role: string;
    serverVersion: string;
    serverAddress: string | null;
    serverPort: number | null;
  }>>`
    SELECT current_database() AS database,
      (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS "databaseOid",
      (SELECT system_identifier::text FROM pg_control_system()) AS "clusterSystemIdentifier",
      current_user AS role,
      current_setting('server_version') AS "serverVersion",
      host(inet_server_addr()) AS "serverAddress",
      inet_server_port() AS "serverPort" WHERE pg_is_in_recovery() = false
  `;
  const row = rows[0];
  if (rows.length !== 1 || !row || row.database !== "bodycast"
    || !/^[1-9][0-9]*$/.test(row.databaseOid)
    || !/^[1-9][0-9]*$/.test(row.clusterSystemIdentifier)
    || row.role !== "bodycast" || !/^17\./.test(row.serverVersion)
    || !row.serverAddress || !Number.isInteger(row.serverPort)) {
    throw new Error("Migration-free serving is blocked: Prisma did not reach the expected canonical BodyCast PostgreSQL primary.");
  }
  return [row.database, row.databaseOid, row.clusterSystemIdentifier, row.role, row.serverVersion,
    row.serverAddress, row.serverPort].join("|");
}

async function assertPrismaDatabaseIdentityV1(client: typeof prisma) {
  if (!expectedPrismaDatabaseIdentity) throw new Error("The expected Prisma database identity is required.");
  const actual = await readPrismaDatabaseIdentity(client);
  if (actual !== expectedPrismaDatabaseIdentity) {
    throw new Error("Migration-free serving is blocked: the Prisma DATABASE_URL target differs from bodycast-db-prod.");
  }
  return actual;
}

async function waitForRouteCommit(timeoutMs: number): Promise<string> {
  const readline = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      new Promise<string>((resolve, reject) => {
        readline.once("line", resolve);
        readline.once("close", () => reject(new Error("SSH route did not acknowledge the fenced publication.")));
      }),
      new Promise<string>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("SSH route acknowledgment exceeded the bounded currentness fence.")), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
    readline.close();
  }
}

const verify = async () => {
  if (assertPrismaDatabaseIdentity) {
    const identity = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return assertPrismaDatabaseIdentityV1(tx as unknown as typeof prisma);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5_000, timeout: 15_000 });
    process.stdout.write(`BODYCAST_PRISMA_DB_IDENTITY=${identity}\n`);
    return;
  }
  if (requestedProfileId === null) throw new Error("A positive --profile-id is required for profile-scoped checks.");
  const profileId = requestedProfileId;
  if (ownerAuthorizedActiveEnergyConvergence) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await assertPrismaDatabaseIdentityV1(tx as unknown as typeof prisma);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5_000, timeout: 15_000 });
    const { recalculateModelEpisode } = await import("@/modules/model-episodes/model-episode.service");
    const recalculation = await recalculateModelEpisode({ profileId, requireDependentStages: true });
    const { rebuildUnifiedExperimentalPhysiologyStateV1 } = await import("@/modules/model-episodes/unified-experimental-physiology-state.service");
    await rebuildUnifiedExperimentalPhysiologyStateV1({
      profileId,
      fromDate: recalculation.effectiveReplayFromDate,
      targetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
    });
    process.stdout.write("BODYCAST_ACTIVE_ENERGY_CONVERGENCE_COMPLETE\n");
    return;
  }
  if (waitTrainingRefreshCurrent || waitTrainingRefreshGenerations) {
    await assertPrismaDatabaseIdentityV1(prisma);
    const startedAt = Date.now();
    const timeoutMs = 20 * 60_000;
    let lastObservedState = "";
    let lastOutputAt = startedAt;
    while (Date.now() - startedAt < timeoutMs) {
      const job = await prisma.trainingRefreshJob.findUnique({
        where: { profileId },
        select: {
          requestedGeneration: true,
          completedGeneration: true,
          attemptCount: true,
          lastErrorType: true,
          lastProgressStage: true,
        },
      });
      if (!job) throw new Error("Training refresh convergence is blocked because its durable queue row is missing.");
      const health = await prisma.healthSyncRefreshJob.findUnique({
        where: { profileId },
        select: { requestedGeneration: true, completedGeneration: true, attemptCount: true, lastErrorType: true },
      });
      const lifecycle = await prisma.physiologyV7Lifecycle.findUnique({ where: { profileId } });
      const unifiedCurrent = isUnifiedGenerationCurrentV1(lifecycle)
        && lifecycle.unifiedPublishedRolloutEpoch === lifecycle.unifiedRolloutEpoch;
      const state = JSON.stringify({ ...job, health, unifiedCurrent });
      if (state !== lastObservedState) {
        process.stdout.write(`BODYCAST_TRAINING_REFRESH_PROGRESS ${state}\n`);
        lastObservedState = state;
        lastOutputAt = Date.now();
      }
      const generationsCurrent = job.requestedGeneration === job.completedGeneration
        && (health === null || health.requestedGeneration === health.completedGeneration);
      if (generationsCurrent && (!waitTrainingRefreshCurrent || unifiedCurrent)) {
        process.stdout.write(`${waitTrainingRefreshCurrent ? "BODYCAST_TRAINING_REFRESH_CURRENT" : "BODYCAST_TRAINING_REFRESH_GENERATIONS_CURRENT"} ${state}\n`);
        return;
      }
      if (Date.now() - lastOutputAt >= 30_000) {
        process.stdout.write(`BODYCAST_TRAINING_REFRESH_WAITING ${state}\n`);
        lastOutputAt = Date.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    throw new Error(waitTrainingRefreshCurrent
      ? "Timed out waiting for standard Health/Training refresh and Unified currentness; no queue or source rows were changed."
      : "Timed out waiting for standard Health/Training refresh generations; no queue or source rows were changed.");
  }
  if (!holdCurrentnessFence) {
    if (preTrainingMigration && profileId !== 1) {
      throw new Error("Pre-Training-migration readiness is restricted to production profile 1.");
    }
    const result = await verifyUnifiedV4ReadyForTraffic({
      profileId,
      checkTrainingRefreshQueue: !preTrainingMigration,
    });
    process.stdout.write(JSON.stringify({ command: "unified-v4-traffic-check", ...result, ready: true }) + "\n");
    return;
  }
  if (profileId !== 1) throw new Error("The held production currentness fence is restricted to profile 1.");
  const fenceStartedAt = Date.now();
  // Keep sufficient time for the read-only currentness check and atomic route commit.
  const transactionTimeoutMs = 420_000;
  const routeSafetyMarginMs = 5_000;
  const minimumRouteBudgetMs = 120_000;
  // READ COMMITTED is deliberate: after profile-lock acquisition, readiness
  // checks must observe any publication that committed while the lock waited.
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const readiness = await verifyUnifiedV4ReadyForTraffic({ profileId, client: tx });
    // The existing readiness helper treats an absent queue row as no pending
    // work. This release gate requires the durable row and exact generation equality.
    const trainingRefresh = await tx.trainingRefreshJob.findUnique({
      where: { profileId },
      select: { requestedGeneration: true, completedGeneration: true },
    });
    if (!trainingRefresh || trainingRefresh.requestedGeneration !== trainingRefresh.completedGeneration) {
      throw new Error("Training serving is blocked until requestedGeneration equals completedGeneration.");
    }
    const routeBudgetMs = transactionTimeoutMs - (Date.now() - fenceStartedAt) - routeSafetyMarginMs;
    if (routeBudgetMs < minimumRouteBudgetMs) {
      throw new Error("Unified V4 verification left too little transaction time for a bounded SSH route commit.");
    }
    process.stdout.write(`BODYCAST_UNIFIED_V4_FENCE_READY ${routeBudgetMs}\n`);
    const decision = await waitForRouteCommit(routeBudgetMs);
    if (decision !== "route-committed") throw new Error("SSH route did not commit while Unified V4 currentness was fenced.");
    return { ...readiness, trainingRefresh };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: transactionTimeoutMs });
  process.stdout.write("BODYCAST_UNIFIED_V4_FENCE_COMMITTED " + JSON.stringify(result) + "\n");
};

verify()
  .catch((error: unknown) => {
    process.stderr.write("Forecast V2 serving blocked: " + (error instanceof Error ? error.message : "unknown error") + "\n");
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
