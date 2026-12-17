import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { consumeApplicationAuthLimit, databaseAuthRateLimitStorage } from "@/modules/auth/rate-limit";

const db = vi.hoisted(() => ({ deleteMany: vi.fn(), queryRaw: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: { authRateLimitBucket: { deleteMany: db.deleteMany }, $queryRaw: db.queryRaw },
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(100_000_000);
  db.deleteMany.mockResolvedValue({ count: 0 });
});

afterEach(() => vi.restoreAllMocks());

it("allows a hit at the limit and prunes expired buckets", async () => {
  db.queryRaw.mockResolvedValue([{ hitCount: 2, windowStart: BigInt(100_000) }]);
  await expect(consumeApplicationAuthLimit("login:test", 60, 2)).resolves.toEqual({ allowed: true, retryAfter: null });
  expect(db.deleteMany).toHaveBeenCalledWith({ where: { windowStart: { lt: BigInt(13_600) } } });
});

it("returns the remaining window when limited, with a minimum retry of one second", async () => {
  db.queryRaw.mockResolvedValueOnce([{ hitCount: 3, windowStart: BigInt(99_990) }])
    .mockResolvedValueOnce([{ hitCount: 3, windowStart: BigInt(99_900) }]);
  await expect(databaseAuthRateLimitStorage.consume("login:test", { window: 60, max: 2 }))
    .resolves.toEqual({ allowed: false, retryAfter: 50 });
  await expect(consumeApplicationAuthLimit("login:test", 60, 2))
    .resolves.toEqual({ allowed: false, retryAfter: 1 });
});

it("rejects an atomic update that returns no row", async () => {
  db.queryRaw.mockResolvedValue([]);
  await expect(consumeApplicationAuthLimit("login:test", 60, 2))
    .rejects.toThrow("Auth rate limit storage did not return its atomic update");
});
