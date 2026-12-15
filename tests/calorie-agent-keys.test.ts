import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ queryRaw: vi.fn(), executeRaw: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { $queryRaw: db.queryRaw, $executeRaw: db.executeRaw } }));

import {
  CalorieAgentKeyNameTakenError, createCalorieAgentKey, deleteCalorieAgentKey, listCalorieAgentKeys, resolveCalorieAgentKey,
} from "@/modules/calorie-diary/calorie-agent-keys";

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** The SQL parameters of a Prisma.sql tagged query, in order. */
const params = (sql: { values: unknown[] }) => sql.values;

describe("calorie agent keys", () => {
  beforeEach(() => {
    db.queryRaw.mockReset();
    db.executeRaw.mockReset().mockResolvedValue(1);
  });

  it("creates a key shown once, stores only its hash, and never returns the secret in the view", async () => {
    db.queryRaw.mockResolvedValueOnce([{ id: "k1", name: "Coach", createdAt: new Date(0), lastUsedAt: null, revokedAt: null }]);
    const created = await createCalorieAgentKey(42, "  Coach  ");
    const [, profileId, lookupId, secretHash, name] = params(db.queryRaw.mock.calls[0]![0]);
    expect(created.token).toMatch(/^bc_agent_[A-Za-z0-9_-]{20}\.[A-Za-z0-9_-]+$/);
    expect(profileId).toBe(42);
    expect(name).toBe("Coach");
    const [lookupPart, secret] = created.token.slice("bc_agent_".length).split(".");
    expect(lookupId).toBe(lookupPart);
    expect(secretHash).toBe(sha256(secret));
    expect(secretHash).not.toContain(secret);
    expect(created).not.toHaveProperty("secretHash");
  });

  it("resolves a valid, verified, unrevoked key to its profile and records its use", async () => {
    db.queryRaw.mockResolvedValueOnce([{ id: "k1", profileId: 42, secretHash: sha256("secretvalue"), revoked: false, emailVerified: true, passwordChangeRequired: false }]);
    const token = `bc_agent_${"a".repeat(20)}.secretvalue`;
    const resolved = await resolveCalorieAgentKey(token);
    expect(resolved).toEqual({ profileId: 42, keyId: "k1" });
    expect(db.executeRaw).toHaveBeenCalledTimes(1);
  });

  it("refuses anything that is not a well-formed agent token without touching the database", async () => {
    for (const token of ["", "bc_live_abc.def", `bc_agent_short.secret`, `bc_agent_${"a".repeat(20)}`, `bc_agent_${"a".repeat(20)}.bad secret`]) {
      expect(await resolveCalorieAgentKey(token)).toBeNull();
    }
    expect(db.queryRaw).not.toHaveBeenCalled();
  });

  it("refuses an unknown, revoked, unverified, or password-locked key, and a wrong secret", async () => {
    const token = `bc_agent_${"a".repeat(20)}.secretvalue`;
    db.queryRaw.mockResolvedValueOnce([]);
    expect(await resolveCalorieAgentKey(token)).toBeNull();
    db.queryRaw.mockResolvedValueOnce([{ id: "k1", profileId: 42, secretHash: sha256("secretvalue"), revoked: true, emailVerified: true, passwordChangeRequired: false }]);
    expect(await resolveCalorieAgentKey(token)).toBeNull();
    db.queryRaw.mockResolvedValueOnce([{ id: "k1", profileId: 42, secretHash: sha256("secretvalue"), revoked: false, emailVerified: false, passwordChangeRequired: false }]);
    expect(await resolveCalorieAgentKey(token)).toBeNull();
    db.queryRaw.mockResolvedValueOnce([{ id: "k1", profileId: 42, secretHash: sha256("secretvalue"), revoked: false, emailVerified: true, passwordChangeRequired: true }]);
    expect(await resolveCalorieAgentKey(token)).toBeNull();
    db.queryRaw.mockResolvedValueOnce([{ id: "k1", profileId: 42, secretHash: sha256("othersecret"), revoked: false, emailVerified: true, passwordChangeRequired: false }]);
    expect(await resolveCalorieAgentKey(token)).toBeNull();
    expect(db.executeRaw).not.toHaveBeenCalled();
  });

  it("lists a profile's keys newest first, scoped to that profile", async () => {
    db.queryRaw.mockResolvedValueOnce([{ id: "k2", name: "B" }]);
    expect(await listCalorieAgentKeys(42)).toEqual([{ id: "k2", name: "B" }]);
    expect(params(db.queryRaw.mock.calls[0]![0])).toContain(42);
  });

  it("lists only live keys: a deleted key is gone and an old revoked one is not shown", async () => {
    db.queryRaw.mockResolvedValueOnce([]);
    await listCalorieAgentKeys(42);
    expect(db.queryRaw.mock.calls[0]![0].strings.join(" ")).toContain('"revokedAt" IS NULL');
  });

  it("deletes the caller's own key, and no one else's", async () => {
    expect(await deleteCalorieAgentKey(42, "k1")).toBe(true);
    expect(db.executeRaw.mock.calls[0]![0].strings.join(" ")).toContain("DELETE FROM");
    db.executeRaw.mockResolvedValueOnce(0);
    expect(await deleteCalorieAgentKey(7, "k1")).toBe(false);
    expect(params(db.executeRaw.mock.calls[0]![0])).toEqual(expect.arrayContaining([42, "k1"]));
  });

  it("refuses a name another live key of the profile already has, ignoring case and spaces", async () => {
    db.queryRaw.mockResolvedValueOnce([]);
    await expect(createCalorieAgentKey(42, " ШІ-агент ")).rejects.toBeInstanceOf(CalorieAgentKeyNameTakenError);
    const sql = db.queryRaw.mock.calls[0]![0];
    expect(sql.strings.join(" ")).toContain("lower(btrim(name)) = lower(");
    expect(params(sql)).toContain("ШІ-агент");
  });
});
