import { beforeEach, describe, expect, it, vi } from "vitest";

const profileRepository = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  patchHealthSyncPreferences: vi.fn(),
  getHealthSyncPreferences: vi.fn(),
}));
const authAccess = vi.hoisted(() => ({
  getSessionPrincipal: vi.fn().mockResolvedValue({ profileId: 42, userId: "user-42", method: "session" }),
  isTrustedOrigin: vi.fn().mockReturnValue(true),
  originRejected: vi.fn(() => Response.json({ error: "origin_rejected" }, { status: 403 })),
}));

const trainingService = vi.hoisted(() => ({ expirePendingMatchWaits: vi.fn() }));

vi.mock("@/modules/profile/profile.repository", () => ({ profileRepository }));
vi.mock("@/modules/training/training.service", () => ({ trainingService }));
vi.mock("@/modules/auth/access", () => authAccess);

import { GET, PATCH, PUT } from "@/app/api/v1/profile/route";

const url = "http://localhost/api/v1/profile";
const profile = {
  id: 42,
  locale: "uk",
  sex: "male",
  dateOfBirth: "1990-05-12",
  heightCm: 180,
  targetWeightKg: 81.4,
  targetDate: "2027-06-01",
  createdAt: "2026-08-22T10:00:00.000Z",
  updatedAt: "2026-08-22T10:00:00.000Z",
};

function request(body: unknown): Request {
  return new Request(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchRequest(body: unknown): Request {
  return new Request(url, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("/api/v1/profile", () => {
  beforeEach(() => {
    vi.useRealTimers();
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 42, userId: "user-42", method: "session" });
    authAccess.isTrustedOrigin.mockReturnValue(true);
    profileRepository.get.mockReset();
    profileRepository.update.mockReset();
    profileRepository.patchHealthSyncPreferences.mockReset();
  });

  it("returns null before a profile is created", async () => {
    profileRepository.get.mockResolvedValue(null);
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ profile: null });
  });

  it("keeps legacy target fields in profile read responses", async () => {
    profileRepository.get.mockResolvedValue(profile);
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      profile: { targetWeightKg: 81.4, targetDate: "2027-06-01" },
    });
  });

  it("patches one preference for the authenticated profile without accepting a profile id", async () => {
    profileRepository.patchHealthSyncPreferences.mockResolvedValue(profile);
    const response = await PATCH(patchRequest({ healthSyncPreferences: { restingHeartRate: false } }));

    expect(response.status).toBe(200);
    expect(profileRepository.patchHealthSyncPreferences).toHaveBeenCalledWith(42, { restingHeartRate: false });
    expect(await response.json()).toMatchObject({ profile });
  });

  it.each([
    ["profile id spoof", { profileId: 99, healthSyncPreferences: { restingHeartRate: false } }],
    ["unknown preference", { healthSyncPreferences: { restingHeartRate: false, hideBloodPressure: true } }],
    ["removed always-on preference", { healthSyncPreferences: { steps: false } }],
    ["unknown top-level field", { healthSyncPreferences: { restingHeartRate: false }, userId: "another-user" }],
  ])("rejects %s", async (_label, body) => {
    const response = await PATCH(patchRequest(body));
    expect(response.status).toBe(400);
    expect(profileRepository.patchHealthSyncPreferences).not.toHaveBeenCalled();
  });

  it("stops waiting for the watch on finished sessions when the watch switch is turned off", async () => {
    profileRepository.patchHealthSyncPreferences.mockResolvedValue(profile);
    trainingService.expirePendingMatchWaits.mockResolvedValueOnce(2).mockResolvedValue(0);
    const off = await PATCH(patchRequest({ healthSyncPreferences: { watchForStrengthTraining: false } }));
    expect(off.status).toBe(200);
    // No timeout: every waiting session is settled, until none is left.
    expect(trainingService.expirePendingMatchWaits).toHaveBeenCalledTimes(2);
    expect(trainingService.expirePendingMatchWaits).toHaveBeenCalledWith(42, expect.any(Date), 0);

    trainingService.expirePendingMatchWaits.mockClear();
    await PATCH(patchRequest({ healthSyncPreferences: { watchForStrengthTraining: true } }));
    expect(trainingService.expirePendingMatchWaits).not.toHaveBeenCalled();

    trainingService.expirePendingMatchWaits.mockRejectedValue(new Error("boom"));
    const failing = await PATCH(patchRequest({ healthSyncPreferences: { watchForStrengthTraining: false } }));
    expect(failing.status).toBe(200);
  });

  it("refuses sleep phases while sleep duration is off, and accepts them when duration is on or sent along", async () => {
    profileRepository.getHealthSyncPreferences.mockResolvedValue({ sleepDuration: false });
    const refused = await PATCH(patchRequest({ healthSyncPreferences: { sleepPhases: true } }));
    expect(refused.status).toBe(400);
    expect(profileRepository.patchHealthSyncPreferences).not.toHaveBeenCalled();

    profileRepository.patchHealthSyncPreferences.mockResolvedValue(profile);
    const together = await PATCH(patchRequest({ healthSyncPreferences: { sleepDuration: true, sleepPhases: true } }));
    expect(together.status).toBe(200);

    profileRepository.getHealthSyncPreferences.mockResolvedValue({ sleepDuration: true });
    const allowed = await PATCH(patchRequest({ healthSyncPreferences: { sleepPhases: true } }));
    expect(allowed.status).toBe(200);
    expect(profileRepository.patchHealthSyncPreferences).toHaveBeenLastCalledWith(42, { sleepPhases: true });
  });

  it("refuses resting heart rate while heart rate is off, and accepts it when heart rate is on or sent along", async () => {
    profileRepository.patchHealthSyncPreferences.mockClear();
    profileRepository.getHealthSyncPreferences.mockResolvedValue({ heartRate: false });
    const refused = await PATCH(patchRequest({ healthSyncPreferences: { restingHeartRate: true } }));
    expect(refused.status).toBe(400);
    expect(profileRepository.patchHealthSyncPreferences).not.toHaveBeenCalled();

    profileRepository.patchHealthSyncPreferences.mockResolvedValue(profile);
    const together = await PATCH(patchRequest({ healthSyncPreferences: { heartRate: true, restingHeartRate: true } }));
    expect(together.status).toBe(200);

    profileRepository.getHealthSyncPreferences.mockResolvedValue({ heartRate: true });
    const allowed = await PATCH(patchRequest({ healthSyncPreferences: { restingHeartRate: true } }));
    expect(allowed.status).toBe(200);
    expect(profileRepository.patchHealthSyncPreferences).toHaveBeenLastCalledWith(42, { restingHeartRate: true });

    // Switching heart rate itself off needs no lookup.
    profileRepository.getHealthSyncPreferences.mockClear();
    const off = await PATCH(patchRequest({ healthSyncPreferences: { heartRate: false } }));
    expect(off.status).toBe(200);
    expect(profileRepository.getHealthSyncPreferences).not.toHaveBeenCalled();
  });

  it("uses the authenticated profile and rejects unauthenticated preference writes", async () => {
    authAccess.getSessionPrincipal.mockResolvedValueOnce(null);
    const response = await PATCH(patchRequest({ healthSyncPreferences: { restingHeartRate: false } }));
    expect(response.status).toBe(401);
    expect(profileRepository.patchHealthSyncPreferences).not.toHaveBeenCalled();
  });

  it("updates the authenticated profile and parses decimal comma", async () => {
    profileRepository.update.mockResolvedValue(profile);
    const response = await PUT(request({
      sex: "male",
      dateOfBirth: "1990-05-12",
      heightCm: "180",
      targetWeightKg: "81,4",
      targetDate: "2027-06-01",
    }));

    expect(response.status).toBe(200);
    expect(profileRepository.update).toHaveBeenCalledWith(42, {
      locale: "uk",
      sex: "male",
      dateOfBirth: "1990-05-12",
      heightCm: 180,
      targetWeightKg: 81.4,
      targetDate: "2027-06-01",
    });
  });

  it("accepts a profile-only update without legacy goal fields", async () => {
    profileRepository.update.mockResolvedValue(profile);
    const response = await PUT(request({
      locale: "en",
      sex: "female",
      dateOfBirth: "1991-01-01",
      heightCm: "171.5",
    }));

    expect(response.status).toBe(200);
    const input = profileRepository.update.mock.calls[0]?.[1];
    expect(input).toMatchObject({ locale: "en", sex: "female", heightCm: 171.5 });
    expect(input).not.toHaveProperty("targetWeightKg");
    expect(input).not.toHaveProperty("targetDate");
  });

  it("fully updates a profile and clears omitted goal values", async () => {
    profileRepository.update.mockResolvedValue({ ...profile, targetWeightKg: null, targetDate: null });
    const response = await PUT(request({
      locale: "en",
      sex: "female",
      dateOfBirth: "1991-01-01",
      heightCm: "171.5",
      targetWeightKg: "",
      targetDate: "",
    }));

    expect(response.status).toBe(200);
    expect(profileRepository.update).toHaveBeenCalledWith(42, {
      locale: "en",
      sex: "female",
      dateOfBirth: "1991-01-01",
      heightCm: 171.5,
      targetWeightKg: null,
      targetDate: null,
    });
  });

  it.each([
    ["invalid sex", { ...profile, sex: "other" }],
    ["future date of birth", { ...profile, dateOfBirth: "2999-01-01" }],
    ["invalid height", { ...profile, heightCm: 0 }],
    ["invalid target weight", { ...profile, targetWeightKg: -1 }],
  ])("returns validation errors for %s", async (_label, body) => {
    const response = await PUT(request({
      sex: body.sex,
      dateOfBirth: body.dateOfBirth,
      heightCm: body.heightCm,
      targetWeightKg: body.targetWeightKg,
      targetDate: body.targetDate,
    }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "validation_error" });
    expect(profileRepository.update).not.toHaveBeenCalled();
  });
});
