import { afterEach, describe, expect, it, vi } from "vitest";
import { requestProfile } from "@/lib/profile-request";

describe("requestProfile", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends one request for the parts of a page that ask together, and a new one later", async () => {
    let revision = 0;
    const fetchMock = vi.fn(async () => Response.json({ profile: { revision: revision += 1 } }));
    vi.stubGlobal("fetch", fetchMock);
    const [first, second] = await Promise.all([requestProfile(), requestProfile()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ profile: { revision: 1 } });
    expect(second).toBe(first);
    expect(await requestProfile()).toEqual({ profile: { revision: 2 } });
  });

  it("does not wait for an old request that never answers", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", vi.fn()
        .mockReturnValueOnce(new Promise(() => undefined))
        .mockResolvedValueOnce(Response.json({ profile: null })));
      void requestProfile();
      vi.advanceTimersByTime(2_000);
      await expect(requestProfile()).resolves.toEqual({ profile: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not keep a failure", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ profile: { locale: "uk" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(requestProfile()).rejects.toThrow("offline");
    await expect(requestProfile()).resolves.toBeNull();
    await expect(requestProfile()).resolves.toEqual({ profile: { locale: "uk" } });
  });
});
