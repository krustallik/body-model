import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSessionPrincipal: vi.fn(), isTrustedOrigin: vi.fn(), originRejected: vi.fn() }));
const service = vi.hoisted(() => ({ get: vi.fn(), setTracking: vi.fn() }));
vi.mock("@/modules/auth/access", () => auth);
vi.mock("@/modules/calorie-diary/fibre-preference.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/calorie-diary/fibre-preference.service")>()),
  fibrePreferenceService: service,
}));

import { GET, PATCH } from "@/app/api/v1/profile/fibre/route";
import { FibrePreferenceService, toFibrePreferenceDto } from "@/modules/calorie-diary/fibre-preference.service";

const url = "http://localhost/api/v1/profile/fibre";
const patch = (body: unknown) => new Request(url, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("fibre preference computation", () => {
  it("is off by default and gives the norm from sex and date of birth, never from input", () => {
    expect(toFibrePreferenceDto({ fibreTracking: false, sex: "female", dateOfBirth: "1990-05-01" }, "2026-12-14"))
      .toEqual({ fibreTracking: false, reference: { version: "fibre-intake-reference-v1", grams: 25, ageYears: 36 } });
    expect(toFibrePreferenceDto({ fibreTracking: true, sex: "male", dateOfBirth: "1990-05-01" }, "2026-12-14").reference?.grams).toBe(38);
    expect(toFibrePreferenceDto({ fibreTracking: true, sex: "male", dateOfBirth: "1970-05-01" }, "2026-12-14").reference?.grams).toBe(30);
  });
  it("has no norm without sex or date of birth, rather than a made-up one", () => {
    expect(toFibrePreferenceDto({ fibreTracking: true, sex: null, dateOfBirth: "1990-05-01" }, "2026-12-14").reference).toBeNull();
    expect(toFibrePreferenceDto({ fibreTracking: true, sex: "male", dateOfBirth: null }, "2026-12-14").reference).toBeNull();
  });
  it("reads and writes through its repository with today's date", async () => {
    const repository = { get: vi.fn().mockResolvedValue({ fibreTracking: true, sex: "female", dateOfBirth: "2000-01-01" }), setTracking: vi.fn().mockResolvedValue(null) };
    const instance = new FibrePreferenceService(repository as never, () => "2026-12-14");
    expect(await instance.get(3)).toMatchObject({ fibreTracking: true, reference: { grams: 25, ageYears: 26 } });
    expect(await instance.setTracking(3, false)).toBeNull();
    expect(repository.setTracking).toHaveBeenCalledWith(3, false);
  });
});

describe("/api/v1/profile/fibre", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getSessionPrincipal.mockResolvedValue({ profileId: 9 });
    auth.isTrustedOrigin.mockReturnValue(true);
    auth.originRejected.mockReturnValue(Response.json({ error: "forbidden" }, { status: 403 }));
    service.get.mockResolvedValue({ fibreTracking: false, reference: null });
    service.setTracking.mockResolvedValue({ fibreTracking: true, reference: null });
  });

  it("answers 401 before anything else when signed out", async () => {
    auth.getSessionPrincipal.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
    expect((await PATCH(patch({ fibreTracking: true }))).status).toBe(401);
    expect(service.get).not.toHaveBeenCalled();
    expect(service.setTracking).not.toHaveBeenCalled();
  });
  it("reads the signed-in profile's setting without caching it", async () => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(service.get).toHaveBeenCalledWith(9);
    expect(await response.json()).toEqual({ fibreTracking: false, reference: null });
  });
  it("switches it on and off for that profile only", async () => {
    expect((await PATCH(patch({ fibreTracking: true }))).status).toBe(200);
    expect(service.setTracking).toHaveBeenCalledWith(9, true);
    await PATCH(patch({ fibreTracking: false }));
    expect(service.setTracking).toHaveBeenLastCalledWith(9, false);
  });
  it("refuses a body that is not exactly the switch, and a foreign origin", async () => {
    for (const body of [{}, { fibreTracking: "yes" }, { fibreTracking: true, extra: 1 }, { fibreGoal: 30 }]) {
      expect((await PATCH(patch(body))).status, JSON.stringify(body)).toBe(400);
    }
    auth.isTrustedOrigin.mockReturnValue(false);
    expect((await PATCH(patch({ fibreTracking: true }))).status).toBe(403);
    expect(service.setTracking).not.toHaveBeenCalled();
  });
  it("answers 404 for a missing profile and 500 for a failure", async () => {
    service.setTracking.mockResolvedValue(null);
    expect((await PATCH(patch({ fibreTracking: true }))).status).toBe(404);
    service.get.mockRejectedValue(new Error("db"));
    expect((await GET(new Request(url))).status).toBe(500);
  });
});
