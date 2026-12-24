import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const { claimForLetter, listSignals, recordErrorSignals, recordHeartbeat, releaseClaim } =
  await import("@/modules/operations/operations-signal.repository");

const prisma = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
const NAME = "integration_problem";
const at = (hours: number) => new Date(Date.UTC(2026, 11, 20, hours));
const stored = async () => (await listSignals()).find((row) => row.name === NAME)!;

describe("signals for the owner in PostgreSQL", () => {
  beforeEach(async () => {
    await prisma.operationsSignal.deleteMany({ where: { name: { in: [NAME, "integration_beat"] } } });
  });
  afterAll(async () => {
    await prisma.operationsSignal.deleteMany({ where: { name: { in: [NAME, "integration_beat"] } } });
    await prisma.$disconnect();
  });

  it("adds up errors of one day and starts again after a quiet day", async () => {
    await recordErrorSignals([{ name: NAME, count: 2, detail: "TypeError", lastSeenAt: at(1) }]);
    await recordErrorSignals([{ name: NAME, count: 1, detail: null, lastSeenAt: at(5) }]);
    await expect(stored()).resolves.toMatchObject({ kind: "error", occurrences: 3, lastDetail: null, lastSeenAt: at(5) });
    await recordErrorSignals([{ name: NAME, count: 1, detail: null, lastSeenAt: at(40) }]);
    await expect(stored()).resolves.toMatchObject({ occurrences: 1 });
  });

  it("gives a problem to one container only, and gives it back after a failed letter", async () => {
    await recordErrorSignals([{ name: NAME, count: 4, detail: null, lastSeenAt: at(1) }]);
    const row = await stored();
    await expect(Promise.all([claimForLetter(row, at(2)), claimForLetter(row, at(3))]).then((won) => won.filter(Boolean))).resolves.toHaveLength(1);
    const claimed = await stored();
    expect(claimed.occurrences).toBe(0);
    await releaseClaim(row, claimed.notifiedAt!);
    await expect(stored()).resolves.toMatchObject({ occurrences: 4, notifiedAt: null });
  });

  it("keeps only the last sign of life", async () => {
    await recordHeartbeat("integration_beat", at(1));
    await recordHeartbeat("integration_beat", at(2));
    expect((await listSignals()).find((row) => row.name === "integration_beat")).toMatchObject({ kind: "heartbeat", lastSeenAt: at(2) });
  });
});
