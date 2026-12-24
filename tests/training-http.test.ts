import { describe, expect, it } from "vitest";
import { ProgramChangedError, SessionNotFoundError, SetCreateOperationConflictError, SetCreateOperationTombstonedError, SetCreateOperationUnresolvedError, SetValidationError } from "@/modules/training/training.errors";
import { trainingErrorResponse } from "@/modules/training/training.http";

describe("what a training error answers", () => {
  it("names the version that replaced the program edited in another window", async () => {
    const response = trainingErrorResponse(new ProgramChangedError(12))!;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "program_changed", currentVersionId: 12 });
  });

  it("tells a repeated set apart from a deleted one and from an unknown outcome", async () => {
    expect(trainingErrorResponse(new SetCreateOperationConflictError())!.status).toBe(409);
    expect(trainingErrorResponse(new SetCreateOperationTombstonedError())!.status).toBe(410);
    const unresolved = trainingErrorResponse(new SetCreateOperationUnresolvedError())!;
    expect(unresolved.status).toBe(503);
    expect(await unresolved.json()).toMatchObject({ outcome: "unknown" });
  });

  it("gives the reason of a refused set and leaves an unknown failure to the route", async () => {
    const refused = trainingErrorResponse(new SetValidationError("reps are missing"))!;
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ message: "reps are missing" });
    expect(trainingErrorResponse(new SessionNotFoundError())!.status).toBe(404);
    expect(trainingErrorResponse(new Error("database is down"))).toBeNull();
  });
});
