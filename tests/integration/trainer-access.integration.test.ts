import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TRAINER_CONSENT_VERSION } from "@/modules/trainer/trainer.contract";
import { TrainerRepository } from "@/modules/trainer/trainer.repository";
import { TrainerService } from "@/modules/trainer/trainer.service";
import { TrainerViewService } from "@/modules/trainer/trainer-view.service";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const prisma = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
let clock = new Date("2043-06-10T10:00:00.000Z");
const service = new TrainerService(new TrainerRepository(prisma), () => clock);
// The default sources: the shared training, diary, goals and phone totals exactly as the routes read them.
const view = new TrainerViewService(service, undefined, () => "2043-06-11");
const RANGE = { from: "2043-06-01", to: "2043-06-30" };
const PREFIX = "trainer-access-it";
const people: Record<"trainer" | "stranger" | "trainee" | "second", number> = { trainer: 0, stranger: 0, trainee: 0, second: 0 };

async function person(name: keyof typeof people, trainerMode: boolean) {
  const id = `${PREFIX}-${name}`;
  await prisma.user.create({ data: { id, name, email: `${id}@example.test`, emailVerified: true } });
  people[name] = (await prisma.profile.create({ data: { userId: id, trainerMode }, select: { id: true } })).id;
}

async function codeOf(trainer: number): Promise<string> {
  const invite = await service.createInvite(trainer);
  if (typeof invite === "string") throw new Error(invite);
  return invite.code;
}
const connect = (trainee: number, code: string) => service.connect(trainee, { code, consentVersion: TRAINER_CONSENT_VERSION });
const linkOf = async (trainer: number) => (await service.trainees(trainer))[0]?.linkId ?? "none";

describe("trainer access with PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.$connect();
    await person("trainer", true);
    await person("stranger", true);
    await person("trainee", false);
    await person("second", false);
    const profileId = people.trainee;
    await prisma.strengthDiarySession.create({
      data: {
        profileId, status: "COMPLETED", entryMode: "LIVE", matchStatus: "UNMATCHED",
        webStartedAt: new Date("2043-06-05T16:00:00Z"), webEndedAt: new Date("2043-06-05T17:00:00Z"),
        exercises: { create: { snapshotExerciseName: "Присідання", sortOrder: 0, plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT",
          sets: { create: [{ setNumber: 1, reps: 5, weightKg: 80, rir: 2 }, { setNumber: 2, reps: 5, weightKg: 82.5 }] } } },
      },
    });
    await prisma.strengthDiarySession.create({
      data: { profileId, status: "ACTIVE", entryMode: "LIVE", matchStatus: "PENDING", webStartedAt: new Date("2043-06-06T16:00:00Z") },
    });
    await prisma.dailyHealthData.createMany({ data: [
      { profileId, date: "2043-06-07", weightKg: 71.3, caloriesKcal: 1900, proteinG: 100, fatG: 60, carbsG: 220, rawPayload: {} },
      { profileId, date: "2043-06-08", weightKg: 71.2, caloriesKcal: 0, rawPayload: {} },
    ] });
    await prisma.calorieDiaryEntry.create({
      data: { profileId, date: "2043-06-09", name: "Борщ", amount: 300, unit: "g", basisAmount: 100, caloriesKcalPer100: 50, proteinGPer100: 2, fatGPer100: 2, carbsGPer100: 6, mealSlot: "lunch" },
    });
  });

  afterAll(async () => {
    const ids = Object.values(people);
    await prisma.calorieDiaryEntry.deleteMany({ where: { profileId: { in: ids } } });
    await prisma.strengthSet.deleteMany({ where: { sessionExercise: { profileId: { in: ids } } } });
    await prisma.strengthSessionExercise.deleteMany({ where: { profileId: { in: ids } } });
    await prisma.strengthDiarySession.deleteMany({ where: { profileId: { in: ids } } });
    await prisma.dailyHealthData.deleteMany({ where: { profileId: { in: ids } } });
    await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: { in: ids } } });
    await prisma.profile.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("starts every profile without a trainer mode", async () => {
    expect((await prisma.profile.findUniqueOrThrow({ where: { id: people.trainee }, select: { trainerMode: true } })).trainerMode).toBe(false);
    expect(await service.createInvite(people.trainee)).toBe("not_a_trainer");
  });

  it("does not let a cancelled, expired or switched-off code connect", async () => {
    const cancelled = await codeOf(people.trainer);
    const [open] = await service.listInvites(people.trainer);
    expect(await service.cancelInvite(people.stranger, open!.id)).toBe(false);
    expect(await service.cancelInvite(people.trainer, open!.id)).toBe(true);
    expect(await connect(people.trainee, cancelled)).toBe("invalid_code");

    const expired = await codeOf(people.trainer);
    clock = new Date("2043-06-17T10:00:00.000Z");
    expect(await connect(people.trainee, expired)).toBe("invalid_code");
    clock = new Date("2043-06-10T10:00:00.000Z");

    await service.setTrainerMode(people.trainer, false);
    expect(await connect(people.trainee, expired)).toBe("invalid_code");
    await service.setTrainerMode(people.trainer, true);
    expect(await connect(people.trainer, expired)).toBe("own_code");
    expect(await service.trainees(people.trainer)).toEqual([]);
  });

  it("connects exactly one of two people who use the same code at the same time", async () => {
    const code = await codeOf(people.trainer);
    const results = await Promise.all([connect(people.trainee, code), connect(people.second, code)]);
    expect(results.sort()).toEqual(["connected", "invalid_code"]);
    expect(await service.trainees(people.trainer)).toHaveLength(1);
    await prisma.trainerLink.deleteMany({ where: { trainerProfileId: people.trainer } });
  });

  it("keeps one trainer per trainee and leaves the refused code usable", async () => {
    expect(await connect(people.trainee, await codeOf(people.trainer))).toBe("connected");
    const other = await codeOf(people.stranger);
    expect(await connect(people.trainee, other)).toBe("already_connected");
    expect(await service.previewCode(people.second, other)).toEqual({ trainerName: "stranger" });
    expect(await service.myTrainer(people.trainee)).toEqual({ trainerName: "trainer", connectedAt: clock.toISOString() });
    const stored = await prisma.trainerLink.findUniqueOrThrow({ where: { traineeProfileId: people.trainee } });
    expect(stored.consentVersion).toBe(TRAINER_CONSENT_VERSION);
    await expect(prisma.trainerLink.create({ data: { trainerProfileId: people.second, traineeProfileId: people.second, consentVersion: "x" } })).rejects.toThrow();
  });

  it("shows the trainer finished workouts and food, and nothing about body weight", async () => {
    const linkId = await linkOf(people.trainer);
    const training = await view.training(people.trainer, linkId, RANGE);
    expect(training).toMatchObject({ sessions: [{ date: "2043-06-05", durationMinutes: 60, exercises: [{ name: "Присідання", sets: [{ reps: 5, weightKg: 80, rir: 2 }, { weightKg: 82.5, rir: null }] }] }], steppers: [] });
    const nutrition = await view.nutrition(people.trainer, linkId, RANGE);
    if (!nutrition || nutrition === "module_off") throw new Error("nutrition is readable");
    const day = (date: string) => nutrition.days.find((item) => item.date === date)!;
    expect(nutrition.days).toHaveLength(30);
    expect(day("2043-06-07")).toEqual({ date: "2043-06-07", totals: { caloriesKcal: 1900, proteinG: 100, fatG: 60, carbsG: 220 }, source: "phone", entries: [] });
    expect(day("2043-06-08")).toEqual({ date: "2043-06-08", totals: null, source: null, entries: [] });
    expect(day("2043-06-09")).toMatchObject({ totals: { caloriesKcal: 150 }, source: "diary", entries: [{ name: "Борщ", caloriesKcal: 150 }] });
    expect(await view.list(people.trainer)).toMatchObject([{ name: "trainee", training: { lastDate: "2043-06-05", workoutsLastDays: 1 }, nutrition: { averageKcal: 1025, daysWithData: 2 } }]);
    expect(JSON.stringify([training, nutrition])).not.toMatch(/71\.[23]|weightKg":71/);
  });

  it("shows nothing to another trainer, to the trainee themself, or while trainer mode is off", async () => {
    const linkId = await linkOf(people.trainer);
    for (const caller of [people.stranger, people.trainee, people.second]) {
      expect(await view.trainee(caller, linkId)).toBeNull();
      expect(await view.training(caller, linkId, RANGE)).toBeNull();
      expect(await view.nutrition(caller, linkId, RANGE)).toBeNull();
      expect(await service.removeTrainee(caller, linkId)).toBe(false);
    }
    await service.setTrainerMode(people.trainer, false);
    expect(await view.training(people.trainer, linkId, RANGE)).toBeNull();
    expect(await view.list(people.trainer)).toEqual([]);
    await service.setTrainerMode(people.trainer, true);
    expect(await view.trainee(people.trainer, linkId)).not.toBeNull();
  });

  it("closes a module the trainee switches off", async () => {
    const linkId = await linkOf(people.trainer);
    await prisma.$executeRaw`UPDATE "Profile" SET "healthSyncPreferences" = "healthSyncPreferences" || '{"nutritionTracking":false}'::jsonb WHERE "id" = ${people.trainee}`;
    expect(await view.nutrition(people.trainer, linkId, RANGE)).toBe("module_off");
    expect(await view.training(people.trainer, linkId, RANGE)).not.toBe("module_off");
  });

  it("ends access at once when either side disconnects, without touching the trainee's data", async () => {
    const first = await linkOf(people.trainer);
    expect(await service.leaveTrainer(people.trainee)).toBe(true);
    expect(await view.training(people.trainer, first, RANGE)).toBeNull();
    expect(await service.myTrainer(people.trainee)).toBeNull();
    expect(await service.leaveTrainer(people.trainee)).toBe(false);

    expect(await connect(people.trainee, await codeOf(people.trainer))).toBe("connected");
    const second = await linkOf(people.trainer);
    expect(second).not.toBe(first);
    expect(await service.removeTrainee(people.trainer, second)).toBe(true);
    expect(await view.trainee(people.trainer, second)).toBeNull();
    expect(await prisma.strengthDiarySession.count({ where: { profileId: people.trainee } })).toBe(2);
    expect(await prisma.calorieDiaryEntry.count({ where: { profileId: people.trainee } })).toBe(1);
  });
});
