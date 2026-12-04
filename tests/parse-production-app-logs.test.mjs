import { describe, expect, it } from "vitest";
import {
  MAX_INPUT_BYTES,
  MAX_LINE_BYTES,
  MAX_LINES,
  summarizeProductionAppLogs,
} from "../scripts/parse-production-app-logs.mjs";

const timestamp = "2026-12-04T10:11:12.123Z";
const record = (event, level, fields = {}) => JSON.stringify({ timestamp, level, event, ...fields });

describe("summarizeProductionAppLogs", () => {
  it("aggregates recognized health and worker events without copying fields", () => {
    const raw = [
      record("health_sync_success", "info", {
        profileId: 8751,
        sessionId: "private-session-777",
        dayDate: "2026-12-04",
        derivedWorkoutCount: 2,
        strengthTrainingMinutes: 48,
        created: 1,
        updated: 0,
        modelPublicationStatus: "current",
        prunedDays: 0,
        prunedSnapshots: 0,
        retentionCutoffDate: "2025-12-04",
      }),
      record("experimental_strength_active_energy_refresh_failed", "warn", {
        stage: "strength-active-energy-shadow-refresh",
        errorType: "KnownError",
        errorCode: "P2002",
        errorFrame: "src/modules/training/training.service.ts:123:4",
        message: "health values and identifiers must not escape",
      }),
    ].join("\n") + "\n";

    const result = summarizeProductionAppLogs(raw);
    expect(result.status).toBe("complete");
    expect(result.acceptedRecords).toBe(2);
    expect(result.eventCounts.health_sync_success).toBe(1);
    expect(result.eventCounts.experimental_strength_active_energy_refresh_failed).toBe(1);
    expect(result.levelCounts).toEqual({ info: 1, warn: 1, error: 0 });
    const serialized = JSON.stringify(result);
    for (const secret of ["8751", "private-session-777", "2026-12-04", "P2002", "health values", "strength-active-energy-shadow-refresh"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("counts malformed lines and unknown names without echoing their content", () => {
    const raw = [
      "not json; profile=private-profile-94",
      record("future_event_with_sensitive_identifier_123", "error", { workoutId: "do-not-print" }),
      JSON.stringify({ timestamp: "yesterday", level: "warn", event: "health_sync_failed" }),
    ].join("\n");
    const result = summarizeProductionAppLogs(raw);
    expect(result.status).toBe("partial");
    expect(result.malformedRecords).toBe(2);
    expect(result.rejectedRecords).toBe(1);
    expect(JSON.stringify(result)).not.toContain("private-profile");
    expect(JSON.stringify(result)).not.toContain("future_event");
    expect(JSON.stringify(result)).not.toContain("do-not-print");
  });

  it("enforces byte, line-size, line-count, and truncation bounds", () => {
    const longLine = "x".repeat(MAX_LINE_BYTES + 1);
    const tooManyLines = Array.from({ length: MAX_LINES + 1 }, () => record("application_startup", "info")).join("\n");
    const oversized = Buffer.alloc(MAX_INPUT_BYTES + 1, 0x20);

    expect(summarizeProductionAppLogs(longLine).malformedRecords).toBe(1);
    const lineBounded = summarizeProductionAppLogs(tooManyLines);
    expect(lineBounded.status).toBe("partial");
    expect(lineBounded.linesSeen).toBe(MAX_LINES);
    expect(lineBounded.truncated).toBe(true);
    const byteBounded = summarizeProductionAppLogs(oversized);
    expect(byteBounded.inputBytes).toBe(MAX_INPUT_BYTES);
    expect(byteBounded.truncated).toBe(true);
    expect(byteBounded.status).toBe("partial");
  });

  it("represents unavailable and invalid UTF-8 input without exposing content", () => {
    expect(summarizeProductionAppLogs(null, { unavailable: true })).toMatchObject({
      status: "unavailable",
      inputBytes: 0,
      acceptedRecords: 0,
      truncated: false,
    });
    const invalidUtf8 = summarizeProductionAppLogs(Buffer.from([0xc3, 0x28]));
    expect(invalidUtf8.status).toBe("partial");
    expect(invalidUtf8.malformedRecords).toBe(1);
    expect(JSON.stringify(invalidUtf8)).not.toContain("�");
  });
});
