import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE } from "@/modules/model-episodes/physiology-v7-persistence.repository";

const prisma = new PrismaClient();
let profileId: number;

async function waitForChildClose(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("close", onClose);
      resolvePromise(closed);
    };
    const onClose = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("close", onClose);
    if (child.exitCode !== null || child.signalCode !== null) finish(true);
  });
}

async function stopChildAndWait(child: ReturnType<typeof spawn>): Promise<void> {
  if (await waitForChildClose(child, 0)) return;
  child.kill("SIGTERM");
  if (await waitForChildClose(child, 2_000)) return;
  child.kill("SIGKILL");
  if (!(await waitForChildClose(child, 2_000))) {
    throw new Error(`Manual recalculation child ${child.pid ?? "unknown"} did not close after SIGKILL`);
  }
}

describe.sequential("Forecast manual refresh queue concurrency with PostgreSQL", () => {
  beforeAll(async () => {
    const profile = await prisma.profile.create({
      data: {
        sex: "male",
        dateOfBirth: new Date("1990-05-10T00:00:00.000Z"),
        heightCm: 180,
      },
      select: { id: true },
    });
    profileId = profile.id;
  });

  afterAll(async () => {
    if (profileId) {
      await prisma.trainingSourceChange.deleteMany({ where: { profileId } });
      await prisma.trainingRefreshJob.deleteMany({ where: { profileId } });
      await prisma.profile.delete({ where: { id: profileId } });
    }
    await prisma.$disconnect();
  });

  it("coalesces concurrent manual recalculations from separate processes into one pending generation", async () => {
    let releaseProfileLock!: () => void;
    let markProfileLockHeld!: () => void;
    let rejectProfileLockFailure!: (error: unknown) => void;
    const profileLockReleased = new Promise<void>((resolvePromise) => { releaseProfileLock = resolvePromise; });
    const profileLockHeld = new Promise<void>((resolvePromise) => { markProfileLockHeld = resolvePromise; });
    const profileLockFailed = new Promise<never>((_resolve, reject) => { rejectProfileLockFailure = reject; });
    void profileLockFailed.catch(() => undefined);
    const queueUrl = pathToFileURL(resolve(process.cwd(), "src/modules/training/training-refresh-queue.ts")).href;
    const childScript = `
      const { PrismaClient } = await import("@prisma/client");
      const queueModule = await import(${JSON.stringify(queueUrl)});
      const enqueueManualModelRecalculationInTransaction = queueModule.enqueueManualModelRecalculationInTransaction
        ?? queueModule.default?.enqueueManualModelRecalculationInTransaction;
      const prisma = new PrismaClient();
      try {
        const generation = await prisma.$transaction((tx) => enqueueManualModelRecalculationInTransaction(tx, {
          profileId: ${profileId},
          dirtyFromDate: "2041-03-20",
        }));
        process.stdout.write(JSON.stringify({ generation }));
      } finally {
        await prisma.$disconnect();
      }
    `;
    const children: Array<ReturnType<typeof spawn>> = [];
    const childResults: Array<Promise<{ generation: number }>> = [];
    let profileLockTask: Promise<void> | null = null;

    try {
      profileLockTask = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(
            CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS integer),
            CAST(${profileId} AS integer)
          ) IS NULL AS locked
        `;
        markProfileLockHeld();
        await profileLockReleased;
      }, { maxWait: 30_000, timeout: 30_000 }).catch((error: unknown) => {
        rejectProfileLockFailure(error);
        throw error;
      });
      void profileLockTask.catch(() => undefined);
      await Promise.race([profileLockHeld, profileLockFailed]);

      for (let index = 0; index < 2; index += 1) {
        const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
          cwd: process.cwd(),
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        children.push(child);
        const childResult = new Promise<{ generation: number }>((resolvePromise, reject) => {
          let stdout = "";
          let stderr = "";
          child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
          child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
          child.once("error", reject);
          child.once("close", (code) => {
            if (code !== 0) {
              reject(new Error(`Manual recalculation child exited ${code}: ${stderr}`));
              return;
            }
            try {
              resolvePromise(JSON.parse(stdout) as { generation: number });
            } catch (error) {
              reject(new Error(`Manual recalculation child returned invalid output: ${stdout}; ${String(error)}`));
            }
          });
        });
        void childResult.catch(() => undefined);
        childResults.push(childResult);
      }

      const deadline = Date.now() + 10_000;
      let waitingProcessCount = 0;
      while (Date.now() < deadline) {
        const waitingLocks = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)::bigint AS count
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND granted = false
            AND classid = CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS oid)
            AND objid = CAST(${profileId} AS oid)
            AND objsubid = 2
        `;
        waitingProcessCount = Number(waitingLocks[0]?.count ?? BigInt(0));
        if (waitingProcessCount >= 2) break;
        await Promise.race([
          new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 25)),
          profileLockFailed,
        ]);
      }
      expect(waitingProcessCount).toBe(2);

      releaseProfileLock();
      await profileLockTask;
      const results = await Promise.all(childResults);
      expect(results.map(({ generation }) => generation)).toEqual([1, 1]);

      const queued = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } });
      expect(queued).toMatchObject({
        requestedGeneration: 1,
        completedGeneration: 0,
        manualRecalculationGeneration: 1,
      });
      expect(queued.requestedGeneration).toBeGreaterThan(queued.completedGeneration);
    } finally {
      releaseProfileLock();
      const childStopResults = await Promise.allSettled(children.map((child) => stopChildAndWait(child)));
      if (profileLockTask) await profileLockTask.catch(() => undefined);
      const childStopFailure = childStopResults.find((result) => result.status === "rejected");
      if (childStopFailure?.status === "rejected") throw childStopFailure.reason;
    }
  }, 90_000);
});
