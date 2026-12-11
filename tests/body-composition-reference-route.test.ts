import { beforeEach, describe, expect, it, vi } from "vitest";

const repository = vi.hoisted(() => ({ list: vi.fn(), listPage: vi.fn(), create: vi.fn() }));
const authAccess = vi.hoisted(() => ({
  getSessionPrincipal: vi.fn().mockResolvedValue({ profileId: 42, userId: "user-42", method: "session" }),
  isTrustedOrigin: vi.fn().mockReturnValue(true),
  originRejected: vi.fn(() => Response.json({ error: "origin_rejected" }, { status: 403 })),
}));
const demo = vi.hoisted(() => ({
  isLocalDemoMode: vi.fn().mockReturnValue(false),
  localDemoReadOnlyResponse: vi.fn(() => Response.json({ error: "read_only" }, { status: 403 })),
}));

vi.mock("@/modules/body-composition/reference-measurement.repository", () => ({
  bodyCompositionReferenceMeasurementRepository: repository,
  BodyCompositionReferenceConflictError: class BodyCompositionReferenceConflictError extends Error {},
}));
vi.mock("@/modules/auth/access", () => authAccess);
vi.mock("@/modules/demo/local-demo-mode", () => demo);

import { GET, POST } from "@/app/api/v1/profile/body-composition-reference-measurements/route";
import { BodyCompositionReferenceConflictError } from "@/modules/body-composition/reference-measurement.repository";

const url = "http://localhost/api/v1/profile/body-composition-reference-measurements";
const payload = {
  measuredOn: "2026-12-01",
  source: "INBODY",
  deviceModel: "InBody 770",
  protocolNotes: null,
  weightKg: 80,
  bodyFatPercent: 20,
  weightUncertaintyKg: 0.3,
  bodyFatUncertaintyPercentagePoints: 2.5,
  uncertaintyBasis: "published-study",
};

function post(body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify(body),
  });
}

describe("/api/v1/profile/body-composition-reference-measurements", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 42, userId: "user-42", method: "session" });
    authAccess.isTrustedOrigin.mockReturnValue(true);
    demo.isLocalDemoMode.mockReturnValue(false);
  });

  it("lists only the authenticated profile's as-of references", async () => {
    repository.list.mockResolvedValue([]);
    const response = await GET(new Request(`${url}?measuredOnThrough=2026-12-01&enteredBefore=2026-12-02T00%3A00%3A00.000Z`));
    expect(response.status).toBe(200);
    expect(repository.list).toHaveBeenCalledWith(42, {
      measuredOnThrough: "2026-12-01",
      enteredBefore: "2026-12-02T00:00:00.000Z",
    });
  });

  it("returns one page, newest first, for the authenticated profile only", async () => {
    repository.listPage.mockResolvedValue({ measurements: [{ id: 3 }], total: 23 });
    const response = await GET(new Request(`${url}?page=2&pageSize=10`));
    expect(response.status).toBe(200);
    expect(repository.listPage).toHaveBeenCalledWith(42, { page: 2, pageSize: 10 });
    expect(await response.json()).toEqual({ measurements: [{ id: 3 }], total: 23, page: 2, pageSize: 10 });
    expect(repository.list).not.toHaveBeenCalled();
  });

  it("defaults the page size and rejects bad paging or paging mixed with as-of parameters", async () => {
    repository.listPage.mockResolvedValue({ measurements: [], total: 0 });
    await GET(new Request(`${url}?page=1`));
    expect(repository.listPage).toHaveBeenCalledWith(42, { page: 1, pageSize: 10 });
    for (const query of ["page=0", "page=1&pageSize=51", "page=abc", "pageSize=5", "page=1&measuredOnThrough=2026-12-01&enteredBefore=2026-12-02T00%3A00%3A00.000Z"]) {
      expect((await GET(new Request(`${url}?${query}`))).status).toBe(400);
    }
  });

  it("creates a reference under the principal profile and ignores no client profile identity", async () => {
    repository.create.mockResolvedValue({ created: true, measurement: { id: 8, ...payload } });
    const response = await POST(post(payload));
    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(42, expect.objectContaining({ measuredOn: payload.measuredOn }));
  });

  it("rejects future-dated measurements at the API boundary", async () => {
    const response = await POST(post({ ...payload, measuredOn: "2999-12-31" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "validation_error",
      details: [{ path: ["measuredOn"], message: "measurement date must not be in the future" }],
    });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it.each([
    ["profile id spoof", { ...payload, profileId: 99 }],
    ["daily-health payload", { ...payload, rawPayload: { weightKg: 80 } }],
  ])("rejects %s", async (_label, body) => {
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("requires both as-of bounds", async () => {
    const response = await GET(new Request(`${url}?measuredOnThrough=2026-12-01`));
    expect(response.status).toBe(400);
    expect(repository.list).not.toHaveBeenCalled();
  });

  it("rejects unauthorized writes and untrusted origins", async () => {
    authAccess.getSessionPrincipal.mockResolvedValueOnce(null);
    expect((await POST(post(payload))).status).toBe(401);
    authAccess.isTrustedOrigin.mockReturnValue(false);
    expect((await POST(post(payload))).status).toBe(403);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("supports immutable idempotent replay", async () => {
    repository.create.mockResolvedValue({ created: false, measurement: { id: 8, ...payload } });
    const response = await POST(post(payload));
    expect(response.status).toBe(200);
  });

  it("returns conflict when a device/date natural key already has different data", async () => {
    repository.create.mockRejectedValue(new BodyCompositionReferenceConflictError());
    const response = await POST(post(payload));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "reference_measurement_conflict" });
  });
});
