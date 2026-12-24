import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const repository = vi.hoisted(() => ({
  recordErrorSignals: vi.fn(), recordHeartbeat: vi.fn(), listSignals: vi.fn(),
  claimForLetter: vi.fn(), releaseClaim: vi.fn(), findOwnerEmail: vi.fn(),
}));
const mail = vi.hoisted(() => ({ sendTransactionalEmail: vi.fn(), transactionalEmailConfigured: vi.fn() }));
vi.mock("@/modules/operations/operations-signal.repository", () => repository);
vi.mock("@/lib/transactional-email", () => mail);

import { internalErrorResponse } from "@/lib/http/internal-error";
import { logEvent } from "@/lib/logger";
import { dueSignals, ownerLetter, type OperationsSignalRow } from "@/modules/operations/operations-signal";
import { recordErrorsForOwner, sendDueOwnerLetter, startOwnerLetters, startWorkerHeartbeat } from "@/modules/operations/owner-alert.service";

const now = new Date("2026-12-24T12:00:00.000Z");
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const row = (over: Partial<OperationsSignalRow>): OperationsSignalRow => ({
  name: "health_sync_failed", kind: "error", occurrences: 3, lastSeenAt: ago(1), lastDetail: null, notifiedAt: null, ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  repository.recordHeartbeat.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { bodycastErrorListener?: unknown }).bodycastErrorListener;
});

describe("which problems reach the owner", () => {
  it("waits for a third error of the same kind, but not when work has stopped", () => {
    expect(dueSignals([row({ occurrences: 2 })], now)).toEqual([]);
    expect(dueSignals([row({ occurrences: 3 })], now)).toHaveLength(1);
    expect(dueSignals([row({ name: "training_refresh_gave_up_until_next_slot", occurrences: 1 })], now)).toHaveLength(1);
  });

  it("writes about the same problem at most once a day", () => {
    expect(dueSignals([row({ occurrences: 50, notifiedAt: ago(23) })], now)).toEqual([]);
    expect(dueSignals([row({ occurrences: 50, notifiedAt: ago(25) })], now)).toHaveLength(1);
    expect(dueSignals([row({ occurrences: 0, notifiedAt: ago(25) })], now)).toEqual([]);
  });

  it("notices a missed backup and a silent worker", () => {
    const backup = row({ name: "database_backup", kind: "heartbeat", occurrences: 0, lastSeenAt: ago(35) });
    expect(dueSignals([backup], now)).toEqual([]);
    expect(dueSignals([{ ...backup, lastSeenAt: ago(37) }], now)).toHaveLength(1);
    expect(dueSignals([{ ...backup, lastSeenAt: ago(60), notifiedAt: ago(5) }], now)).toEqual([]);
    expect(dueSignals([row({ name: "background_worker", kind: "heartbeat", lastSeenAt: ago(2), notifiedAt: ago(3) })], now)).toHaveLength(1);
    expect(dueSignals([row({ name: "something_else", kind: "heartbeat", lastSeenAt: ago(500) })], now)).toEqual([]);
  });

  it("explains each problem in plain words and escapes the markup", () => {
    const letter = ownerLetter([
      row({ name: "api_internal_error GET v1/days", lastDetail: "Error <b> src/x.ts:1:2" }),
      row({ name: "database_backup", kind: "heartbeat", lastSeenAt: ago(40) }),
      row({ name: "unknown_event" }),
    ], "Europe/Bratislava");
    expect(letter.subject).toBe("BodyCast: проблем на сайті 3");
    expect(letter.text).toContain("Помилка сервера: GET v1/days");
    expect(letter.text).toContain("Немає свіжої резервної копії бази");
    expect(letter.text).toContain("unknown_event");
    expect(letter.html).not.toContain("<b> src");
    expect(ownerLetter([row({})], "Europe/Bratislava").subject).toBe("BodyCast: Дані з телефону не збереглися");
  });
});

describe("collecting errors", () => {
  it("stores one count per problem after a burst, without the error text", async () => {
    vi.useFakeTimers();
    recordErrorsForOwner();
    const response = internalErrorResponse(new TypeError("secret text"), "GET v1/days", { "cache-control": "no-store" });
    internalErrorResponse(new TypeError("secret text"), "GET v1/days");
    logEvent("error", "health_sync_failed");
    logEvent("warn", "not_an_error");
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ error: "internal_error" });
    expect(repository.recordErrorSignals).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(repository.recordErrorSignals).toHaveBeenCalledTimes(1);
    const [signals] = repository.recordErrorSignals.mock.calls[0]!;
    expect(signals).toMatchObject([{ name: "api_internal_error GET v1/days", count: 2 }, { name: "health_sync_failed", count: 1, detail: null }]);
    expect(signals[0].detail).toMatch(/^TypeError/);
    expect(JSON.stringify(signals)).not.toContain("secret text");
  });

  it("never loops when the database cannot store the errors", async () => {
    vi.useFakeTimers();
    recordErrorsForOwner();
    repository.recordErrorSignals.mockRejectedValue(new Error("down"));
    logEvent("error", "health_sync_failed");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repository.recordErrorSignals).toHaveBeenCalledTimes(1);
  });
});

describe("the letter", () => {
  beforeEach(() => {
    repository.listSignals.mockResolvedValue([row({}), row({ name: "diagnostics_failed" })]);
    repository.findOwnerEmail.mockResolvedValue("owner@example.test");
    repository.claimForLetter.mockResolvedValue(true);
  });

  it("names only the problems this container claimed", async () => {
    repository.claimForLetter.mockResolvedValueOnce(false);
    await expect(sendDueOwnerLetter(now)).resolves.toBe(1);
    expect(mail.sendTransactionalEmail).toHaveBeenCalledTimes(1);
    expect(mail.sendTransactionalEmail.mock.calls[0]![0]).toMatchObject({ email: "owner@example.test", subject: "BodyCast: diagnostics_failed" });
  });

  it("sends nothing without a problem, an owner or a claim", async () => {
    repository.claimForLetter.mockResolvedValue(false);
    await expect(sendDueOwnerLetter(now)).resolves.toBe(0);
    repository.findOwnerEmail.mockResolvedValue(null);
    await expect(sendDueOwnerLetter(now)).resolves.toBe(0);
    repository.listSignals.mockResolvedValue([]);
    await expect(sendDueOwnerLetter(now)).resolves.toBe(0);
    expect(mail.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("gives the problems back when the mail service fails", async () => {
    mail.sendTransactionalEmail.mockRejectedValue(new Error("mail down"));
    await expect(sendDueOwnerLetter(now)).rejects.toThrow("mail down");
    expect(repository.releaseClaim).toHaveBeenCalledTimes(2);
  });

  it("checks regularly when mail is set up, and the worker reports that it is alive", async () => {
    vi.useFakeTimers();
    startOwnerLetters();
    expect(repository.listSignals).not.toHaveBeenCalled();
    mail.transactionalEmailConfigured.mockReturnValue(true);
    repository.listSignals.mockRejectedValueOnce(new Error("down")).mockResolvedValue([]);
    startOwnerLetters();
    startWorkerHeartbeat();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(repository.listSignals).toHaveBeenCalledTimes(3);
    expect(repository.recordHeartbeat).toHaveBeenCalledTimes(2);
    expect(repository.recordHeartbeat).toHaveBeenCalledWith("background_worker", expect.any(Date));
  });
});
