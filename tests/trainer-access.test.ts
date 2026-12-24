import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSessionPrincipal: vi.fn(), isTrustedOrigin: vi.fn(), originRejected: vi.fn() }));
const limit = vi.hoisted(() => ({ consumeApplicationAuthLimit: vi.fn() }));
const service = vi.hoisted(() => ({
  isTrainer: vi.fn(), setTrainerMode: vi.fn(), listInvites: vi.fn(), createInvite: vi.fn(), cancelInvite: vi.fn(), previewCode: vi.fn(),
  connect: vi.fn(), myTrainer: vi.fn(), leaveTrainer: vi.fn(), removeTrainee: vi.fn(),
}));
const view = vi.hoisted(() => ({ list: vi.fn(), trainee: vi.fn(), training: vi.fn(), nutrition: vi.fn() }));
vi.mock("@/modules/auth/access", () => auth);
vi.mock("@/modules/auth/rate-limit", () => limit);
vi.mock("@/modules/trainer/trainer.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/trainer/trainer.service")>()), trainerService: service,
}));
vi.mock("@/modules/trainer/trainer-view.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/trainer/trainer-view.service")>()), trainerViewService: view,
}));

import * as mine from "@/app/api/v1/profile/trainer/route";
import * as preview from "@/app/api/v1/profile/trainer/preview/route";
import * as invites from "@/app/api/v1/trainer/invites/route";
import * as invite from "@/app/api/v1/trainer/invites/[id]/route";
import * as trainees from "@/app/api/v1/trainer/trainees/route";
import * as trainee from "@/app/api/v1/trainer/trainees/[linkId]/route";
import * as training from "@/app/api/v1/trainer/trainees/[linkId]/training/route";
import * as nutrition from "@/app/api/v1/trainer/trainees/[linkId]/nutrition/route";
import type { AgentDiaryDay } from "@/modules/calorie-diary/calorie-diary.range";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS } from "@/modules/profile/profile.preferences";
import { TRAINER_CONSENT_VERSION, TRAINER_MAX_OPEN_INVITES, TrainerRangeSchema } from "@/modules/trainer/trainer.contract";
import { newTrainerCode, normalizeTrainerCode, trainerCodeHash } from "@/modules/trainer/trainer-code";
import { averageDailyKcal, buildNutritionDays } from "@/modules/trainer/trainer-nutrition";
import { TrainerService, type AccessibleTrainee } from "@/modules/trainer/trainer.service";
import { TrainerViewService } from "@/modules/trainer/trainer-view.service";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const TRAINER = 1;
const TRAINEE = 2;

describe("trainer code", () => {
  it("is ten unambiguous symbols in two groups and survives how people type it", () => {
    const code = newTrainerCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    expect(normalizeTrainerCode(` ${code.toLowerCase().replace("-", " – ")} `)).toBe(code.replace("-", ""));
  });
  it("covers the whole alphabet from random bytes", () => {
    expect(newTrainerCode(() => Uint8Array.from([0, 31, 32, 255, 1, 2, 3, 4, 5, 6]))).toBe("A9A9B-CDEFG");
  });
  it.each(["", "ABCDE", "ABCDE-FGHJ0", "ABCDE-FGHJKL"])("refuses %j", (input) => expect(normalizeTrainerCode(input)).toBeNull());
  it("is stored only as a hash", () => {
    expect(trainerCodeHash("ABCDEFGHJK")).toMatch(/^[0-9a-f]{64}$/);
    expect(trainerCodeHash("ABCDEFGHJK")).not.toBe(trainerCodeHash("ABCDEFGHJL"));
  });
});

describe("trainer service", () => {
  const repository = {
    isTrainer: vi.fn(), setTrainerMode: vi.fn(), createInvite: vi.fn(), listOpenInvites: vi.fn(), cancelInvite: vi.fn(), findOpenInvite: vi.fn(),
    connect: vi.fn(), trainerOf: vi.fn(), endAsTrainee: vi.fn(), endAsTrainer: vi.fn(), listLinks: vi.fn(), findLink: vi.fn(),
  };
  const subject = new TrainerService(repository as never, () => NOW);
  beforeEach(() => {
    Object.values(repository).forEach((mock) => mock.mockReset());
    repository.isTrainer.mockResolvedValue(true);
    repository.listOpenInvites.mockResolvedValue([]);
    repository.createInvite.mockImplementation(async ({ expiresAt }: { expiresAt: Date }) => ({ id: "i1", createdAt: NOW, expiresAt }));
  });

  it("creates a code for seven days and stores only its hash", async () => {
    const created = await subject.createInvite(TRAINER);
    if (typeof created === "string") throw new Error(created);
    expect(created.expiresAt).toBe("2026-12-31T12:00:00.000Z");
    const stored = repository.createInvite.mock.calls[0]![0];
    expect(stored.codeHash).toBe(trainerCodeHash(created.code.replace("-", "")));
    expect(JSON.stringify(stored)).not.toContain(created.code.replace("-", ""));
  });
  it("gives no code to a person who is not a trainer, or past the limit", async () => {
    repository.isTrainer.mockResolvedValueOnce(false);
    expect(await subject.createInvite(TRAINER)).toBe("not_a_trainer");
    repository.listOpenInvites.mockResolvedValue(Array.from({ length: TRAINER_MAX_OPEN_INVITES }, () => ({ id: "x", createdAt: NOW, expiresAt: NOW })));
    expect(await subject.createInvite(TRAINER)).toBe("too_many_invites");
    expect(repository.createInvite).not.toHaveBeenCalled();
  });
  it("previews who the code belongs to, and refuses one's own code and garbage", async () => {
    repository.findOpenInvite.mockResolvedValue({ id: "i1", trainerProfileId: TRAINER, trainerName: "Олена" });
    expect(await subject.previewCode(TRAINEE, "abcde fghjk")).toEqual({ trainerName: "Олена" });
    expect(await subject.previewCode(TRAINER, "abcde fghjk")).toBe("own_code");
    repository.findOpenInvite.mockClear();
    expect(await subject.previewCode(TRAINEE, "nope")).toBe("invalid_code");
    expect(await subject.connect(TRAINEE, { code: "nope", consentVersion: TRAINER_CONSENT_VERSION })).toBe("invalid_code");
    expect(repository.findOpenInvite).not.toHaveBeenCalled();
    expect(repository.connect).not.toHaveBeenCalled();
  });
  it("resolves a trainee with the modules they left on", async () => {
    const row = { id: "l1", traineeProfileId: TRAINEE, traineeName: "Марія", connectedAt: NOW, healthSyncPreferences: { ...HEALTH_SYNC_PREFERENCE_DEFAULTS, nutritionTracking: false } };
    repository.findLink.mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    expect(await subject.trainee(TRAINER, "l1")).toEqual({
      linkId: "l1", profileId: TRAINEE, name: "Марія", connectedAt: NOW.toISOString(), trainingEnabled: true, nutritionEnabled: false,
    });
    expect(repository.findLink).toHaveBeenCalledWith(TRAINER, "l1");
    expect(await subject.trainee(TRAINER, "other")).toBeNull();
  });
});

describe("what a trainer reads", () => {
  const person: AccessibleTrainee = { linkId: "l1", profileId: TRAINEE, name: "Марія", connectedAt: NOW.toISOString(), trainingEnabled: true, nutritionEnabled: true };
  const access = { trainee: vi.fn(), trainees: vi.fn() };
  const sources = {
    training: { training: vi.fn(), workoutDates: vi.fn() }, diary: { range: vi.fn() }, goals: { get: vi.fn() }, nutrition: vi.fn(),
  };
  const subject = new TrainerViewService(access as never, sources as never, () => "2026-12-24");
  const range = { from: "2026-12-18", to: "2026-12-24" };
  const reads = () => [sources.training.training, sources.training.workoutDates, sources.diary.range, sources.goals.get, sources.nutrition];
  beforeEach(() => {
    [access.trainee, access.trainees, ...reads()].forEach((mock) => mock.mockReset());
    sources.goals.get.mockResolvedValue(null);
  });

  it("reads nothing without an active connection", async () => {
    access.trainee.mockResolvedValue(null);
    expect(await subject.trainee(TRAINER, "l1")).toBeNull();
    expect(await subject.training(TRAINER, "l1", range)).toBeNull();
    expect(await subject.nutrition(TRAINER, "l1", range)).toBeNull();
    reads().forEach((mock) => expect(mock).not.toHaveBeenCalled());
  });
  it("reads nothing of a module the trainee switched off", async () => {
    const off = { ...person, trainingEnabled: false, nutritionEnabled: false };
    access.trainee.mockResolvedValue(off);
    access.trainees.mockResolvedValue([off]);
    expect(await subject.training(TRAINER, "l1", range)).toBe("module_off");
    expect(await subject.nutrition(TRAINER, "l1", range)).toBe("module_off");
    expect(await subject.list(TRAINER)).toMatchObject([{ training: { enabled: false, lastDate: null }, nutrition: { enabled: false, averageKcal: null, targetKcal: null } }]);
    reads().forEach((mock) => expect(mock).not.toHaveBeenCalled());
  });
  it("never hands the trainee's profile id to the browser", async () => {
    access.trainee.mockResolvedValue(person);
    expect(await subject.trainee(TRAINER, "l1")).toEqual({ linkId: "l1", name: "Марія", connectedAt: NOW.toISOString(), trainingEnabled: true, nutritionEnabled: true });
  });
  it("summarises the last week: workouts with today, food over finished days", async () => {
    access.trainees.mockResolvedValue([person]);
    sources.training.workoutDates.mockResolvedValue(["2026-11-30", "2026-12-17", "2026-12-18", "2026-12-23"]);
    sources.nutrition.mockResolvedValue([
      { date: "2026-12-20", caloriesKcal: 1400, proteinG: null, fatG: null, carbsG: null, nutritionSource: "diary" },
      { date: "2026-12-21", caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0, nutritionSource: "phone" },
      { date: "2026-12-22", caloriesKcal: 1501, proteinG: null, fatG: null, carbsG: null, nutritionSource: "phone" },
    ]);
    sources.goals.get.mockResolvedValue({ mode: "grams", proteinG: 100, fatG: 50, carbsG: 200 });
    const [summary] = await subject.list(TRAINER);
    expect(summary!.training).toEqual({ enabled: true, lastDate: "2026-12-23", workoutsLastDays: 2 });
    expect(summary!.nutrition).toEqual({ enabled: true, averageKcal: 1451, targetKcal: 1650, daysWithData: 2 });
    expect(sources.nutrition).toHaveBeenCalledWith(TRAINEE, { from: "2026-12-17", to: "2026-12-23" });
    expect(sources.training.workoutDates).toHaveBeenCalledWith(TRAINEE, { from: "2026-10-26", to: "2026-12-24" });
  });
  it("joins the selected day totals with the diary entries", async () => {
    access.trainee.mockResolvedValue(person);
    sources.diary.range.mockResolvedValue({ days: [{ date: "2026-12-24", hasData: false, entries: [], totals: null, bySlot: {} }] });
    sources.nutrition.mockResolvedValue([]);
    expect(await subject.nutrition(TRAINER, "l1", range)).toEqual({
      ...range, targets: { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null }, days: [{ date: "2026-12-24", totals: null, source: null, entries: [] }],
    });
  });
});

describe("nutrition days", () => {
  const entry = { id: 5, name: "Борщ", brand: null, mealSlot: "lunch", amount: 300, unit: "g", caloriesKcal: 200, proteinG: 8, fatG: 7, carbsG: 25, fibreG: 4, quick: false, aiAssisted: true, portionLabel: null, portionCount: null } as const;
  const diaryDay = (date: string, over: Partial<AgentDiaryDay> = {}): AgentDiaryDay => ({ date, hasData: false, entries: [], totals: null, bySlot: {}, ...over });
  const phone = (date: string, caloriesKcal: number | null) => ({ date, caloriesKcal, proteinG: 90, fatG: 60, carbsG: 210, nutritionSource: "phone" as const });

  it("keeps a day without food as no data, never a zero", () => {
    expect(buildNutritionDays([diaryDay("2026-12-01"), diaryDay("2026-12-02")], [phone("2026-12-02", 0)])).toEqual([
      { date: "2026-12-01", totals: null, source: null, entries: [] },
      { date: "2026-12-02", totals: null, source: null, entries: [] },
    ]);
  });
  it("gives only totals for a phone day and shows entries for a diary day", () => {
    const [phoneDay, diary] = buildNutritionDays(
      [diaryDay("2026-12-01"), diaryDay("2026-12-02", { hasData: true, entries: [entry], totals: { caloriesKcal: 200, proteinG: 8, fatG: 7, carbsG: 25 } as never })],
      [phone("2026-12-01", 1900), { date: "2026-12-02", caloriesKcal: 200, proteinG: 8, fatG: 7, carbsG: 25, nutritionSource: "diary" }],
    );
    expect(phoneDay).toEqual({ date: "2026-12-01", totals: { caloriesKcal: 1900, proteinG: 90, fatG: 60, carbsG: 210 }, source: "phone", entries: [] });
    expect(diary!.source).toBe("diary");
    // Fibre and the AI mark are not part of what the trainee agreed to share.
    expect(Object.keys(diary!.entries[0]!).sort()).toEqual(["amount", "brand", "caloriesKcal", "carbsG", "fatG", "id", "mealSlot", "name", "portionCount", "portionLabel", "proteinG", "quick", "unit"]);
  });
  it("keeps an unknown total unknown when an entry has no calories", () => {
    const totals = { caloriesKcal: null, proteinG: 8, fatG: 7, carbsG: 25 } as never;
    expect(buildNutritionDays([diaryDay("2026-12-02", { hasData: true, entries: [{ ...entry, caloriesKcal: null }], totals })], [])[0])
      .toMatchObject({ totals: { caloriesKcal: null, proteinG: 8 }, source: "diary" });
  });
  it("has no average without data", () => expect(averageDailyKcal([phone("2026-12-01", 0)])).toEqual({ averageKcal: null, daysWithData: 0 }));
});

describe("range", () => {
  it.each([["2026-12-01", "2026-12-31", true], ["2026-12-02", "2026-12-01", false], ["2026-01-01", "2026-12-31", false], ["2026-13-01", "2026-12-31", false]])(
    "%s to %s is accepted: %s", (from, to, ok) => expect(TrainerRangeSchema.safeParse({ from, to }).success).toBe(ok));
});

describe("trainer routes", () => {
  const url = "http://localhost/api/v1/trainer";
  const request = (method: string, body?: unknown, search = "") => new Request(`${url}${search}`, {
    method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const link = { params: Promise.resolve({ linkId: "l1" }) };
  const id = { params: Promise.resolve({ id: "i1" }) };
  const consent = { code: "ABCDE-FGHJK", consentAccepted: true, consentVersion: TRAINER_CONSENT_VERSION };
  const range = "?from=2026-12-01&to=2026-12-31";
  const calls: Array<[string, () => Promise<Response>]> = [
    ["GET my trainer", () => mine.GET(request("GET"))],
    ["PATCH mode", () => mine.PATCH(request("PATCH", { trainerMode: true }))],
    ["POST connect", () => mine.POST(request("POST", consent))],
    ["DELETE my trainer", () => mine.DELETE(request("DELETE"))],
    ["POST preview", () => preview.POST(request("POST", { code: "ABCDE-FGHJK" }))],
    ["GET invites", () => invites.GET(request("GET"))],
    ["POST invite", () => invites.POST(request("POST"))],
    ["DELETE invite", () => invite.DELETE(request("DELETE"), id)],
    ["GET trainees", () => trainees.GET(request("GET"))],
    ["GET trainee", () => trainee.GET(request("GET"), link)],
    ["DELETE trainee", () => trainee.DELETE(request("DELETE"), link)],
    ["GET training", () => training.GET(request("GET", undefined, range), link)],
    ["GET nutrition", () => nutrition.GET(request("GET", undefined, range), link)],
  ];
  const everyService = () => [...Object.values(service), ...Object.values(view)];

  beforeEach(() => {
    [...everyService(), ...Object.values(auth), limit.consumeApplicationAuthLimit].forEach((mock) => mock.mockReset());
    auth.getSessionPrincipal.mockResolvedValue({ profileId: TRAINER });
    auth.isTrustedOrigin.mockReturnValue(true);
    auth.originRejected.mockImplementation(() => Response.json({ error: "origin_not_allowed" }, { status: 403 }));
    limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: true, retryAfter: null });
    service.isTrainer.mockResolvedValue(true);
  });

  it.each(calls)("%s answers 401 to a signed-out caller and touches nothing", async (_name, call) => {
    auth.getSessionPrincipal.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    everyService().forEach((mock) => expect(mock).not.toHaveBeenCalled());
  });
  it.each(calls.filter(([name]) => !name.startsWith("GET")))("%s refuses a foreign origin", async (_name, call) => {
    auth.isTrustedOrigin.mockReturnValue(false);
    expect((await call()).status).toBe(403);
    everyService().forEach((mock) => expect(mock).not.toHaveBeenCalled());
  });
  it.each(calls)("%s answers 500 without details when the read fails", async (_name, call) => {
    everyService().forEach((mock) => mock.mockRejectedValue(new Error("secret detail")));
    const response = await call();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal_error" });
  });
  it("answers 404 for a connection that is not the caller's", async () => {
    [view.trainee, view.training, view.nutrition].forEach((mock) => mock.mockResolvedValue(null));
    service.removeTrainee.mockResolvedValue(false);
    service.cancelInvite.mockResolvedValue(false);
    expect((await trainee.GET(request("GET"), link)).status).toBe(404);
    expect((await training.GET(request("GET", undefined, range), link)).status).toBe(404);
    expect((await nutrition.GET(request("GET", undefined, range), link)).status).toBe(404);
    expect((await trainee.DELETE(request("DELETE"), link)).status).toBe(404);
    expect((await invite.DELETE(request("DELETE"), id)).status).toBe(404);
    expect(view.training).toHaveBeenCalledWith(TRAINER, "l1", { from: "2026-12-01", to: "2026-12-31" });
  });
  it("answers 403 for a switched-off module and for a person who is not a trainer", async () => {
    view.training.mockResolvedValue("module_off");
    expect((await training.GET(request("GET", undefined, range), link)).status).toBe(403);
    service.isTrainer.mockResolvedValue(false);
    expect((await trainees.GET(request("GET"))).status).toBe(403);
    expect(view.list).not.toHaveBeenCalled();
    service.createInvite.mockResolvedValue("not_a_trainer");
    expect((await invites.POST(request("POST"))).status).toBe(403);
  });
  it("needs the consent of the current version to connect", async () => {
    for (const body of [{ code: "ABCDE-FGHJK" }, { ...consent, consentAccepted: false }, { ...consent, consentVersion: "trainer-consent-v0" }]) {
      expect((await mine.POST(request("POST", body))).status).toBe(400);
    }
    expect(service.connect).not.toHaveBeenCalled();
    service.connect.mockResolvedValue("connected");
    service.myTrainer.mockResolvedValue({ trainerName: "Олена", connectedAt: NOW.toISOString() });
    const response = await mine.POST(request("POST", consent));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ trainer: { trainerName: "Олена", connectedAt: NOW.toISOString() } });
  });
  it.each([["invalid_code", 404], ["own_code", 422], ["already_connected", 409]] as const)("reports %s as %i", async (error, status) => {
    service.connect.mockResolvedValue(error);
    const response = await mine.POST(request("POST", consent));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });
  it("stops guessing codes before looking one up", async () => {
    limit.consumeApplicationAuthLimit.mockResolvedValue({ allowed: false, retryAfter: 30 });
    const response = await preview.POST(request("POST", { code: "ABCDE-FGHJK" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect((await mine.POST(request("POST", consent))).status).toBe(429);
    expect(service.previewCode).not.toHaveBeenCalled();
    expect(service.connect).not.toHaveBeenCalled();
  });
  it("returns private answers without caching", async () => {
    view.list.mockResolvedValue([]);
    const response = await trainees.GET(request("GET"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await training.GET(request("GET"), link)).status).toBe(400);
  });
});
