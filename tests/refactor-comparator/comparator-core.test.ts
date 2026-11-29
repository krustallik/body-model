import { describe, expect, it } from "vitest";
import manifest from "../fixtures/refactor-comparator/invariants-v1.json";
import type { ComparatorClockFieldPolicy } from "../../scripts/refactor/comparator-core.mjs";
import {
  aggregateSuiteCases,
  assertAdditiveManifestExtension,
  assertApprovedMigrationInventory,
  assertApprovedV7BackfillEvidence,
  assertApprovedV7DeltaEvidence,
  APPROVED_V7_INVALIDATION_BACKFILL_MIGRATION,
  APPROVED_V7_MIGRATIONS,
  APPROVED_V7_SOURCE_INVALIDATION_MIGRATION,
  canonicalizeJson,
  deriveDatabaseClockTransitions,
  diffJson,
  hasAddedComparatorHarnessCases,
  parseComparatorArgs,
  sha256,
  sortObservationsByCaseId,
  stableJson,
  validateComparatorDatabaseUrl,
  validateManifest,
  validateResolvedPostgresImage,
  validateRelativePath,
} from "../../scripts/refactor/comparator-core.mjs";

const beforeTarget = {
  host: "127.0.0.1",
  port: 55436,
  database: "bodycast_refactor_before_test",
  role: "bodycast_refactor_before_test_runner",
};
const afterTarget = {
  host: "127.0.0.1",
  port: 55437,
  database: "bodycast_refactor_after_test",
  role: "bodycast_refactor_after_test_runner",
};

type MutableComparatorManifest = {
  determinism: { clock: string; randomSeed: string };
  postgres: {
    image: string;
    before: { port: number };
    snapshotTables: string[];
    databaseClockFields: Record<string, unknown>;
  };
  unitSuites: Array<{ paths: string[] }>;
  observations: Array<{ path: string }>;
  integrationSuites: Array<{ id: string; clockMode: string }>;
};

function cloneManifestForMutation(): MutableComparatorManifest {
  return structuredClone(manifest) as unknown as MutableComparatorManifest;
}

describe("refactor comparator core", () => {
  it("allows only the exact appended V7 source-invalidation migration pair", () => {
    const base = [
      { name: "20261127120000_prior", checksum: "a".repeat(64) },
    ];
    const approved = APPROVED_V7_MIGRATIONS.map((migration, index) => ({
      name: migration.name,
      checksum: String.fromCharCode(98 + index).repeat(64),
    }));
    const blobs = Object.fromEntries(APPROVED_V7_MIGRATIONS.map(({ path, blob }) => [path, blob]));
    expect(assertApprovedMigrationInventory(base, base, undefined)).toBeNull();
    expect(assertApprovedMigrationInventory(
      base,
      [...base, ...approved],
      blobs,
    )).toEqual(APPROVED_V7_MIGRATIONS.map((migration, index) => ({
      ...migration,
      checksum: approved[index]!.checksum,
    })));

    expect(() => assertApprovedMigrationInventory(
      base,
      [{ ...base[0]!, checksum: "c".repeat(64) }, ...approved],
      blobs,
    )).toThrow(/changed or reordered a frozen migration/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, { name: "20261128120001_unapproved", checksum: "d".repeat(64) }, approved[1]!],
      blobs,
    )).toThrow(/unapproved, reordered, or backdated/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, approved[0]!],
      blobs,
    )).toThrow(/exactly the two approved migrations/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, ...approved],
      { ...blobs, "prisma/migrations/unexpected/migration.sql": "x".repeat(40) },
    )).toThrow(/exactly the two approved V7 migration blobs/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, ...approved],
      { ...blobs, [APPROVED_V7_INVALIDATION_BACKFILL_MIGRATION.path]: "0".repeat(40) },
    )).toThrow(/exact owner-approved V7 migration set/);
  });

  it("accepts only the exact V7 persisted-result invalidation backfill", () => {
    const results = [
      { id: 990000, profileId: 1, date: "2097-02-01", result: { output: 0 }, resultFingerprint: "9".repeat(64) },
      { id: 990001, profileId: 2, date: "2098-02-03", result: { output: 1 }, resultFingerprint: "a".repeat(64) },
      { id: 990002, profileId: 2, date: "2098-02-10", result: { output: 2 }, resultFingerprint: "b".repeat(64) },
      { id: 990003, profileId: 3, date: "2098-03-04", result: { output: 3 }, resultFingerprint: "c".repeat(64) },
    ];
    const lifecycle = [{
      profileId: 2,
      staleFromDate: "2100-01-01",
      invalidationGeneration: 4,
      currentThroughDate: "2098-02-28",
      productionStaleFromDate: null,
      productionPublishedGeneration: 4,
      unifiedPublishedGeneration: 4,
      unifiedTargetRevision: "unified-experimental-physiology-state-v3-relative-muscle-daily-cumulative-diagnostics",
      unifiedRolloutEpoch: 0,
      unifiedPublishedRolloutEpoch: null,
      unifiedPublicationBlockedFromDate: null,
      unifiedPublicationBlockedSource: null,
      stateVersion: "bodycast-physiology-v7-state-v3",
      sourceNormalizationVersion: "bodycast-v7-source-normalization-1",
      dailyRuntimeVersion: "bodycast-physiology-daily-runtime-v7-1",
      rangeRebuildVersion: "bodycast-physiology-range-rebuild-v7-1",
      rebuildServiceVersion: "bodycast-physiology-v7-rebuild-service-1",
      createdAt: "2026-01-01T00:00:00.000+00:00",
      updatedAt: "2026-01-01T00:00:00.000+00:00",
    }];
    const transactionTimestamp = "2099-01-01T00:00:00.000+00:00";
    const insertedLifecycle = (profileId: number, staleFromDate: string) => ({
      profileId,
      staleFromDate,
      invalidationGeneration: 1,
      currentThroughDate: null,
      productionStaleFromDate: null,
      productionPublishedGeneration: null,
      unifiedPublishedGeneration: null,
      unifiedTargetRevision: lifecycle[0]!.unifiedTargetRevision,
      unifiedRolloutEpoch: 0,
      unifiedPublishedRolloutEpoch: null,
      unifiedPublicationBlockedFromDate: null,
      unifiedPublicationBlockedSource: null,
      stateVersion: "bodycast-physiology-v7-state-v3",
      sourceNormalizationVersion: "bodycast-v7-source-normalization-1",
      dailyRuntimeVersion: "bodycast-physiology-daily-runtime-v7-1",
      rangeRebuildVersion: "bodycast-physiology-range-rebuild-v7-1",
      rebuildServiceVersion: "bodycast-physiology-v7-rebuild-service-1",
      createdAt: transactionTimestamp,
      updatedAt: transactionTimestamp,
    });
    const rawSources = {
      dailyHealthData: [{ id: 990004, profileId: 2, date: "2098-02-05", rawPayload: { fixture: "v7-backfill", raw: "preserve" } }],
      healthSyncSnapshots: [],
      workouts: [],
    };
    const identity = { results, lifecycle, rawSources, rawSourcesFingerprint: sha256(stableJson(rawSources)), transactionTimestamp: null };
    const baseline = { before: identity, after: identity };
    const candidate = {
      before: structuredClone(identity),
      after: {
        results: structuredClone(results),
        lifecycle: [
          insertedLifecycle(1, "2097-02-01"),
          {
            ...lifecycle[0]!,
            staleFromDate: "2098-02-03",
            invalidationGeneration: 5,
            currentThroughDate: "2098-02-02",
            updatedAt: transactionTimestamp,
          },
          insertedLifecycle(3, "2098-03-04"),
        ],
        rawSources: structuredClone(rawSources),
        rawSourcesFingerprint: sha256(stableJson(rawSources)),
        transactionTimestamp,
      },
    };
    expect(assertApprovedV7BackfillEvidence(baseline, candidate)).toMatchObject({
      status: "APPROVED_DELTA",
      migration: APPROVED_V7_INVALIDATION_BACKFILL_MIGRATION,
      affectedProfiles: [
        { profileId: 1, staleFromDate: "2097-02-01", generation: 1 },
        { profileId: 2, staleFromDate: "2098-02-03", generation: 5 },
        { profileId: 3, staleFromDate: "2098-03-04", generation: 1 },
      ],
      unaffectedProfilesWithoutResults: [4],
      resultRowsUnchanged: true,
      rawSourcesUnchanged: true,
    });

    const alteredOutput = structuredClone(candidate);
    alteredOutput.after.results[0]!.resultFingerprint = "0".repeat(64);
    expect(() => assertApprovedV7BackfillEvidence(baseline, alteredOutput)).toThrow(/changed persisted V7 outputs/);

    const alteredRaw = structuredClone(candidate);
    alteredRaw.after.rawSources.dailyHealthData.push({
      id: 1,
      profileId: 4,
      date: "2098-02-06",
      rawPayload: { fixture: "v7-backfill-sentinel", raw: "unexpected" },
    });
    alteredRaw.after.rawSourcesFingerprint = sha256(stableJson(alteredRaw.after.rawSources));
    expect(() => assertApprovedV7BackfillEvidence(baseline, alteredRaw)).toThrow(/raw source data/);

    const missingProfile = structuredClone(candidate);
    missingProfile.after.lifecycle = missingProfile.after.lifecycle.filter(({ profileId }) => profileId !== 3);
    expect(() => assertApprovedV7BackfillEvidence(baseline, missingProfile)).toThrow(/did not invalidate only profiles/);

    const wrongDate = structuredClone(candidate);
    wrongDate.after.lifecycle[1]!.staleFromDate = "2098-03-03";
    expect(() => assertApprovedV7BackfillEvidence(baseline, wrongDate)).toThrow(/did not invalidate only profiles/);

    for (const [profileId, field, value] of [
      [1, "stateVersion", "unapproved-version"],
      [3, "productionPublishedGeneration", 1],
      [3, "unifiedRolloutEpoch", 1],
    ] as const) {
      const changedCollateralField = structuredClone(candidate);
      const row = changedCollateralField.after.lifecycle.find(({ profileId: rowProfileId }) => rowProfileId === profileId)!;
      Object.assign(row, { [field]: value });
      expect(() => assertApprovedV7BackfillEvidence(baseline, changedCollateralField)).toThrow(/did not invalidate only profiles/);
    }

    const changedBaseline = structuredClone(candidate);
    changedBaseline.before.results[0]!.date = "2098-02-02";
    changedBaseline.after.results[0]!.date = "2098-02-02";
    expect(() => assertApprovedV7BackfillEvidence(baseline, changedBaseline)).toThrow(/different frozen fixture state/);
  });

  it("accepts the exact V7 source mutation matrix and preserves raw rows between comparator sides", () => {
    const expected = ["DailyHealthData", "HealthSyncSnapshot", "Workout"].flatMap((kind) => {
      const dates = kind === "DailyHealthData"
        ? { insert: [null, "2098-02-03"], update: ["2098-02-04", "2098-02-04"], delete: ["2098-02-05", null], "date-change": ["2098-02-10", "2098-02-08"], "profile-reassignment": ["2098-02-11", "2098-02-11"] }
        : kind === "Workout"
          ? { insert: [null, "2098-02-06"], update: ["2098-02-07", "2098-02-07"], delete: ["2098-02-09", null], "date-change": ["2098-02-12", "2098-02-13"], "profile-reassignment": ["2098-02-14", "2098-02-14"] }
          : { insert: [null, "2098-02-03"], update: ["2098-02-04", "2098-02-04"], delete: ["2098-02-05", null], "date-change": ["2098-02-10", "2098-02-08"], "profile-reassignment": ["2098-02-10", "2098-02-10"] };
      return Object.entries(dates).map(([operation, [oldDate, newDate]]) => ({
        caseId: `${kind}.${operation}`, kind, operation,
        oldProfileId: operation === "insert" ? null : 2,
        newProfileId: operation === "delete" ? null : operation === "profile-reassignment" ? 3 : 2,
        oldDate, newDate,
      }));
    });
    const initialState = (profileId: number) => ({
      profileId,
      staleFromDate: "2100-01-01",
      invalidationGeneration: 0,
      currentThroughDate: null,
      stateVersion: "bodycast-physiology-v7-state-v3",
      sourceNormalizationVersion: "bodycast-v7-source-normalization-1",
      dailyRuntimeVersion: "bodycast-physiology-daily-runtime-v7-1",
      rangeRebuildVersion: "bodycast-physiology-range-rebuild-v7-1",
      rebuildServiceVersion: "bodycast-physiology-v7-rebuild-service-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const sourceRows = (entry: typeof expected[number]) => {
      const id = 900000 + expected.indexOf(entry) + 1;
      const workoutParents = {
        insert: { before: null, after: 900101 },
        update: { before: 900102, after: 900102 },
        delete: { before: 900103, after: null },
        "date-change": { before: 900104, after: 900105 },
        "profile-reassignment": { before: 900106, after: 900107 },
      } as const;
      const row = (profileId: number, date: string, phase: "before" | "after") => entry.kind === "Workout"
        ? {
          id, profileId,
          dailyHealthDataId: workoutParents[entry.operation as keyof typeof workoutParents][phase],
          sourceIdentity: `refactor:v7-approved-delta:${id}`,
          type: entry.operation === "update" && phase === "after" ? "Run" : "Walk",
          rawPayload: { fixture: "v7-approved-delta", kind: entry.kind },
          createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
        }
        : {
          id, profileId, date,
          ...(entry.operation === "update" && phase === "after" ? { steps: 100 } : { steps: null }),
          rawPayload: { fixture: "v7-approved-delta", kind: entry.kind },
          createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
        };
      const before = entry.operation === "insert" ? null : row(entry.oldProfileId!, entry.oldDate!, "before");
      const after = entry.operation === "delete" ? null : row(entry.newProfileId!, entry.newDate!, "after");
      return { before, after };
    };
    const observations = (side: "before" | "candidate") => expected.map((entry) => {
      const raw = sourceRows(entry);
      const initial = [1, 2, 3].map(initialState);
      const earliest = entry.oldDate === null ? entry.newDate!
        : entry.newDate === null ? entry.oldDate
          : entry.oldDate < entry.newDate ? entry.oldDate : entry.newDate;
      const oldAffected = entry.operation === "profile-reassignment" && entry.kind !== "Workout"
        ? new Map<number, string>() : new Map([[1, earliest]]);
      const candidateAffected = entry.operation === "profile-reassignment"
        ? new Map([[2, entry.oldDate!], [3, entry.newDate!]])
        : new Map([[2, entry.operation === "insert" ? entry.newDate! : entry.operation === "delete" ? entry.oldDate! : earliest]]);
      const profiles = initial.map((state) => {
        const affected = (side === "before" ? oldAffected : candidateAffected).get(state.profileId);
        return {
          profileId: state.profileId,
          initial: { state, updatedAt: "2026-01-01T00:00:00.000Z" },
          after: affected
            ? { state: { ...state, staleFromDate: affected, invalidationGeneration: 1 }, updatedAtChanged: true }
            : { state: structuredClone(state), updatedAtChanged: false },
        };
      });
      const rawSource = { rawSourceBefore: raw.before, rawSourceAfter: raw.after };
      return {
        ...entry,
        sourceDateBefore: entry.oldDate,
        sourceDateAfter: entry.newDate,
        ...rawSource,
        rawFingerprints: { before: sha256(stableJson(raw.before)), after: sha256(stableJson(raw.after)) },
        profiles,
      };
    });
    const before = observations("before");
    const candidate = observations("candidate");
    expect(assertApprovedV7DeltaEvidence(before, candidate)).toMatchObject({
      status: "APPROVED_DELTA",
      migration: APPROVED_V7_SOURCE_INVALIDATION_MIGRATION,
      sourceCases: expected.map(({ caseId, kind, operation, oldDate, newDate }) => ({
        caseId, kind, operation, oldDate, newDate, rawUnchangedAcrossComparatorSides: true,
      })),
    });

    const changedRaw = structuredClone(candidate);
    const changedRawSource = changedRaw[1]!.rawSourceAfter as { rawPayload: Record<string, unknown> };
    changedRawSource.rawPayload = { ...changedRawSource.rawPayload, marker: "changed" };
    expect(() => assertApprovedV7DeltaEvidence(before, changedRaw)).toThrow(/changed raw source data/);

    const changedFingerprint = structuredClone(candidate);
    changedFingerprint[1]!.rawFingerprints.after = "0".repeat(64);
    expect(() => assertApprovedV7DeltaEvidence(before, changedFingerprint)).toThrow(/fingerprint is invalid or changed/);

    const extraObservationField = structuredClone(candidate);
    (extraObservationField[0] as Record<string, unknown>).approved = true;
    expect(() => assertApprovedV7DeltaEvidence(before, extraObservationField)).toThrow(/unsupported fields/);

    const wrongSourceDate = structuredClone(candidate);
    (wrongSourceDate[3] as { sourceDateAfter: string }).sourceDateAfter = "2098-02-11";
    expect(() => assertApprovedV7DeltaEvidence(before, wrongSourceDate)).toThrow(/actual source dates/);

    const wrongProfile = structuredClone(candidate);
    wrongProfile[14]!.profiles[2]!.after = {
      state: { ...wrongProfile[14]!.profiles[2]!.initial.state, staleFromDate: "2098-02-11", invalidationGeneration: 1 },
      updatedAtChanged: true,
    };
    expect(() => assertApprovedV7DeltaEvidence(before, wrongProfile)).toThrow(/unexpected profile, date/);

    const collateralField = structuredClone(candidate);
    const collateralState = collateralField[1]!.profiles[2]!.after.state as Record<string, unknown>;
    collateralState.currentThroughDate = "2098-02-05";
    expect(() => assertApprovedV7DeltaEvidence(before, collateralField)).toThrow(/unexpected profile, date/);

    expect(() => assertApprovedV7DeltaEvidence(before, candidate.slice(0, -1))).toThrow(/missing or contains extra/);
    const missingProfileReassignment = structuredClone(candidate);
    missingProfileReassignment[14]!.profiles[2]!.after = {
      state: missingProfileReassignment[14]!.profiles[2]!.initial.state,
      updatedAtChanged: false,
    };
    expect(() => assertApprovedV7DeltaEvidence(before, missingProfileReassignment)).toThrow(/unexpected profile, date/);
  });

  it("requires exact full source SHAs and all explicit arguments", () => {
    expect(parseComparatorArgs([
      "--base-sha", "A".repeat(40),
      "--candidate-sha", "b".repeat(40),
      "--manifest", "tests/fixtures/refactor-comparator/invariants-v1.json",
      "--evidence-dir", "C:/evidence/stage-1a",
    ])).toEqual({
      baseSha: "a".repeat(40),
      candidateSha: "b".repeat(40),
      manifest: "tests/fixtures/refactor-comparator/invariants-v1.json",
      evidenceDir: "C:/evidence/stage-1a",
    });
    expect(() => parseComparatorArgs([
      "--base-sha", "1234",
      "--candidate-sha", "b".repeat(40),
      "--manifest", "tests/fixtures/refactor-comparator/invariants-v1.json",
      "--evidence-dir", "C:/evidence/stage-1a",
    ])).toThrow(/full 40-character/);
    expect(() => parseComparatorArgs(["--base-sha", "a".repeat(40), "--base-sha", "b".repeat(40)] )).toThrow(/Duplicate/);
    expect(() => parseComparatorArgs(["--unknown", "value"])).toThrow(/Unknown/);
    expect(() => parseComparatorArgs([])).toThrow(/Required/);
  });

  it("accepts only repository-relative POSIX paths", () => {
    expect(validateRelativePath("tests/example.test.ts", "path")).toBe("tests/example.test.ts");
    for (const path of ["", "/etc/passwd", "C:/secret/file", "tests/../secret", "tests//file", "tests\\file"]) {
      expect(() => validateRelativePath(path, "path")).toThrow();
    }
  });

  it("validates the frozen manifest and rejects changed database identities, tables, and suite paths", () => {
    expect(validateManifest(manifest)).toBe(manifest);

    const wrongImage = cloneManifestForMutation();
    wrongImage.postgres.image = "postgres:latest";
    expect(() => validateManifest(wrongImage)).toThrow(/image digest/);

    const invalidClock = cloneManifestForMutation();
    invalidClock.determinism.clock = "2026-11-23T12:00:00Z";
    expect(() => validateManifest(invalidClock)).toThrow(/deterministic clock/);

    const invalidSeed = cloneManifestForMutation();
    invalidSeed.determinism.randomSeed = "not a safe seed!";
    expect(() => validateManifest(invalidSeed)).toThrow(/random seed/);

    const wrongEndpoint = cloneManifestForMutation();
    wrongEndpoint.postgres.before.port = 5432;
    expect(() => validateManifest(wrongEndpoint)).toThrow(/exact allowlisted/);

    const unsafeTable = cloneManifestForMutation();
    unsafeTable.postgres.snapshotTables[0] = "Profile; DROP TABLE Profile";
    expect(() => validateManifest(unsafeTable)).toThrow(/Unsafe PostgreSQL/);

    const untrackedClockTable = cloneManifestForMutation();
    untrackedClockTable.postgres.databaseClockFields.MissingTable = ["createdAt"];
    expect(() => validateManifest(untrackedClockTable)).toThrow(/not in snapshotTables/);

    const unsafeClockField = cloneManifestForMutation();
    unsafeClockField.postgres.databaseClockFields.PhysiologyV7Lifecycle = { "createdAt; DROP TABLE Profile": "zoned-timestamp" };
    expect(() => validateManifest(unsafeClockField)).toThrow(/Unsafe database clock field/);

    const unsupportedClockKind = cloneManifestForMutation();
    const lifecycleClockFields = unsupportedClockKind.postgres.databaseClockFields.PhysiologyV7Lifecycle as Record<string, unknown>;
    lifecycleClockFields.createdAt = "free-text";
    expect(() => validateManifest(unsupportedClockKind)).toThrow(/Unsupported database clock field kind/);

    const incompleteClockPolicy = cloneManifestForMutation();
    incompleteClockPolicy.postgres.databaseClockFields.PhysiologyV7Lifecycle = { updatedAt: "zoned-timestamp" };
    expect(() => validateManifest(incompleteClockPolicy)).toThrow(/exact reviewed clock-field policy/);

    const duplicatePath = cloneManifestForMutation();
    duplicatePath.unitSuites[0].paths.push(duplicatePath.unitSuites[0].paths[0]);
    expect(() => validateManifest(duplicatePath)).toThrow(/test paths contains duplicates/);

    const invalidObservation = cloneManifestForMutation();
    invalidObservation.observations[0].path = "tests/not-in-a-suite.test.ts";
    expect(() => validateManifest(invalidObservation)).toThrow(/not covered by a unit suite/);

    const invalidClockMode = cloneManifestForMutation();
    invalidClockMode.integrationSuites.at(-1)!.clockMode = "warp";
    expect(() => validateManifest(invalidClockMode)).toThrow(/clockMode must be frozen or native/);

    const frozenAuthClock = cloneManifestForMutation();
    frozenAuthClock.integrationSuites.find(({ id }) => id === "postgres-auth-multiuser")!.clockMode = "frozen";
    expect(() => validateManifest(frozenAuthClock)).toThrow(/retain native endpoint time/);

  });

  it("allows only additive comparator corpus growth and retains every prior manifest invariant", () => {
    const base = structuredClone(manifest);
    const candidate = structuredClone(manifest);
    const addedPath = "tests/new-frozen-case.test.ts";
    candidate.unitSuites[0]!.paths.push(addedPath);
    candidate.observations.push({
      id: "NEW-CASE-01/exact-output",
      path: addedPath,
      testName: "captures a newly frozen output",
    });
    expect(assertAdditiveManifestExtension(base, candidate)).toMatchObject({
      additive: true,
      addedUnitPaths: [addedPath],
      addedObservations: ["NEW-CASE-01/exact-output"],
    });

    const removedObservation = structuredClone(candidate);
    removedObservation.observations = removedObservation.observations.filter(({ id }) => id !== "V7-01/state-contract");
    const v7Group = removedObservation.caseGroups.find(({ id }) => id === "V7-01")!;
    v7Group.observationIds = v7Group.observationIds.filter((id) => id !== "V7-01/state-contract");
    expect(() => assertAdditiveManifestExtension(base, removedObservation)).toThrow(/changed or reordered frozen observations/);

    const changedSafety = structuredClone(candidate);
    changedSafety.postgres.before.port += 1;
    expect(() => assertAdditiveManifestExtension(base, changedSafety)).toThrow(/exact allowlisted/);

    const reorderedPaths = structuredClone(candidate);
    reorderedPaths.unitSuites[0]!.paths.reverse();
    expect(() => assertAdditiveManifestExtension(base, reorderedPaths)).toThrow(/changed or reordered frozen unit paths/);

    const reorderedObservations = structuredClone(candidate);
    reorderedObservations.observations.reverse();
    expect(() => assertAdditiveManifestExtension(base, reorderedObservations)).toThrow(/changed or reordered frozen observations/);

    const reorderedSuites = structuredClone(candidate);
    reorderedSuites.integrationSuites.reverse();
    expect(() => assertAdditiveManifestExtension(base, reorderedSuites)).toThrow(/changed or reordered frozen integration suite order/);

    const reorderedGroups = structuredClone(candidate);
    reorderedGroups.caseGroups.reverse();
    expect(() => assertAdditiveManifestExtension(base, reorderedGroups)).toThrow(/changed or reordered frozen case groups/);

    const legacyClockPolicy = cloneManifestForMutation();
    legacyClockPolicy.postgres.databaseClockFields = {
      PhysiologyV7Lifecycle: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
      UnifiedPublicationBlock: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
      Profile: { updatedAt: "local-timestamp" },
    };
    expect(validateManifest(legacyClockPolicy)).toBe(legacyClockPolicy);
    expect(assertAdditiveManifestExtension(legacyClockPolicy, manifest)).toMatchObject({ additive: true });

    const widenedClockPolicy = cloneManifestForMutation();
    widenedClockPolicy.postgres.databaseClockFields.PhysiologyV7DailyResult = {
      createdAt: "zoned-timestamp",
      updatedAt: "zoned-timestamp",
      computedAt: "zoned-timestamp",
    };
    expect(() => validateManifest(widenedClockPolicy)).toThrow(/exact reviewed clock-field policy/);

    const previousClockPolicy = cloneManifestForMutation();
    previousClockPolicy.postgres.databaseClockFields = {
      PhysiologyV7Lifecycle: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
      UnifiedPublicationBlock: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
      PhysiologyV7DailyResult: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
      PhysiologyV7ShadowDiagnostic: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
      Profile: { updatedAt: "local-timestamp" },
    };
    expect(validateManifest(previousClockPolicy)).toBe(previousClockPolicy);
    expect(assertAdditiveManifestExtension(previousClockPolicy, manifest)).toMatchObject({ additive: true });

    expect(() => assertAdditiveManifestExtension(manifest, previousClockPolicy))
      .toThrow(/exact reviewed database clock-field policy/);
  });

  it("selects the candidate test harness when an additive case group is added", () => {
    const noAdditions = {
      addedUnitSuites: [],
      addedIntegrationSuites: [],
      addedUnitPaths: [],
      addedIntegrationArgs: [],
      addedObservations: [],
      addedCaseGroups: [],
    };

    expect(hasAddedComparatorHarnessCases(noAdditions)).toBe(false);
    expect(hasAddedComparatorHarnessCases({ ...noAdditions, addedCaseGroups: ["COMPARATOR-TEST-FIXTURES-AUTH-01"] })).toBe(true);
  });

  it("accepts only the exact isolated before and after PostgreSQL identities", () => {
    expect(validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_before_test_runner:test-only@127.0.0.1:55436/bodycast_refactor_before_test",
      beforeTarget,
      "test",
    )).toEqual({ ...beforeTarget, mode: "test" });
    expect(validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_after_test_runner:test-only@127.0.0.1:55437/bodycast_refactor_after_test",
      afterTarget,
      "test",
    )).toEqual({ ...afterTarget, mode: "test" });
    const authTarget = {
      host: "127.0.0.1",
      port: 55435,
      database: "bodycast_training_postcommit_test",
      role: "bodycast_test_runner",
    };
    expect(validateComparatorDatabaseUrl(
      "postgresql://bodycast_test_runner:test-only@127.0.0.1:55435/bodycast_training_postcommit_test",
      authTarget,
      "test",
    )).toEqual({ ...authTarget, mode: "test" });

    const invalidUrls = [
      ["postgresql://role:test@127.0.0.1:55436/bodycast_refactor_before_test", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@localhost:55436/bodycast_refactor_before_test", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@127.0.0.1:5432/bodycast_refactor_before_test", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@127.0.0.1:55436/bodycast_refactor_after_test", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@127.0.0.1:55436/bodycast_refactor_before_test?sslmode=require", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner@127.0.0.1:55436/bodycast_refactor_before_test", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner%:test@127.0.0.1:55436/bodycast_refactor_before_test", beforeTarget, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@127.0.0.1:55436/bodycast_refactor_before_test", { ...beforeTarget, port: 5432 }, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@127.0.0.1:55436/bodycast_refactor_before_test", beforeTarget, "production"],
    ] as const;
    for (const [url, expected, mode] of invalidUrls) {
      expect(() => validateComparatorDatabaseUrl(url, expected, mode)).toThrow();
    }
  });

  it("accepts an OS-assigned endpoint only for the exact comparator identity and loopback host", () => {
    const before = { ...beforeTarget, port: 49_152 };
    const after = { ...afterTarget, port: 49_153 };
    expect(validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_before_test_runner:test-only@127.0.0.1:49152/bodycast_refactor_before_test",
      before,
      "test",
    )).toEqual({ ...before, mode: "test" });
    expect(validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_after_test_runner:test-only@127.0.0.1:49153/bodycast_refactor_after_test",
      after,
      "test",
    )).toEqual({ ...after, mode: "test" });
    expect(() => validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_before_test_runner:test-only@127.0.0.1:49153/bodycast_refactor_before_test",
      before,
      "test",
    )).toThrow(/host or port/);
    expect(() => validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_before_test_runner:test-only@0.0.0.0:49152/bodycast_refactor_before_test",
      { ...before, host: "0.0.0.0" },
      "test",
    )).toThrow(/identity is not allowlisted/);
    expect(() => validateComparatorDatabaseUrl(
      "postgresql://bodycast_refactor_before_test_runner:test-only@127.0.0.1:49152/bodycast_refactor_after_test",
      before,
      "test",
    )).toThrow(/role or database/);
  });

  it("attests the pinned PostgreSQL content digest through Docker canonical aliases", () => {
    const digest = "b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24";
    expect(validateResolvedPostgresImage(manifest.postgres.image, [
      `postgres@sha256:${digest}`,
      `public.ecr.aws/docker/library/postgres@sha256:${digest}`,
    ])).toBe(`sha256:${digest}`);
    expect(() => validateResolvedPostgresImage("postgres:latest", [`postgres@sha256:${digest}`])).toThrow(/reference or digest/);
    expect(() => validateResolvedPostgresImage(manifest.postgres.image, ["postgres@sha256:" + "a".repeat(64)])).toThrow(/content digest/);
  });

  it("canonicalizes object key order while preserving numeric, null, and array semantics", () => {
    expect(stableJson({ z: 1, a: { y: 2, x: 3 } })).toBe(stableJson({ a: { x: 3, y: 2 }, z: 1 }));
    expect(canonicalizeJson({ z: 1, a: 2 })).toEqual({ a: 2, z: 1 });
    expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]));
    expect(stableJson({ value: 0 })).not.toBe(stableJson({ value: null }));
    expect(stableJson({ value: 0 })).not.toBe(stableJson({ value: "0" }));
    expect(() => stableJson({ value: undefined })).toThrow(/JSON-compatible/);
    expect(() => stableJson(-0)).toThrow(/negative zero/);
    expect(() => stableJson(Number.NaN)).toThrow(/finite/);
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => stableJson(sparse)).toThrow(/holes/);
  });

  it("reports exact API, fingerprint, numeric, reorder, missing, and extra differences", () => {
    expect(diffJson({ status: 200, body: { count: 1 }, fingerprint: "a" }, {
      status: 200, body: { count: 2 }, fingerprint: "a",
    })).toEqual([{
      path: "$.body.count",
      before: { present: true, value: 1 },
      after: { present: true, value: 2 },
    }]);
    expect(diffJson({ value: null }, { value: 0 })[0]).toMatchObject({ path: "$.value" });
    expect(diffJson({ value: 1 }, { value: "1" })[0]).toMatchObject({ path: "$.value" });
    expect(diffJson({ fingerprint: "before" }, { fingerprint: "after" })[0].path).toBe("$.fingerprint");
    expect(diffJson({ status: 200, body: {} }, { status: 201, body: {} })[0].path).toBe("$.status");
    expect(diffJson({ value: null }, {})[0]).toEqual({
      path: "$.value",
      before: { present: true, value: null },
      after: { present: false },
    });
    expect(diffJson({}, { value: null })[0]).toEqual({
      path: "$.value",
      before: { present: false },
      after: { present: true, value: null },
    });
    expect(diffJson([1, 2], [2, 1])).toEqual([
      { path: "$[0]", before: { present: true, value: 1 }, after: { present: true, value: 2 } },
      { path: "$[1]", before: { present: true, value: 2 }, after: { present: true, value: 1 } },
    ]);
    expect(diffJson([1], [1, 2])[0]).toEqual({
      path: "$[1]",
      before: { present: false },
      after: { present: true, value: 2 },
    });
  });

  it("orders captured observations by stable case ID without changing their values", () => {
    const later = { caseId: "TRAIN-02/case", value: [2, 1] };
    const earlier = { caseId: "ENERGY-01/case", value: [1, 2] };
    expect(sortObservationsByCaseId([later, earlier])).toEqual([earlier, later]);
    expect(sortObservationsByCaseId([later, earlier])).toEqual(sortObservationsByCaseId([earlier, later]));
    expect(sortObservationsByCaseId([later, earlier])[1].value).toEqual([2, 1]);
    expect(() => sortObservationsByCaseId([{} as { caseId: string }])).toThrow(/string case IDs/);
  });

  it("compares clock-field update transitions without comparing environment wall time", () => {
    const policy: ComparatorClockFieldPolicy = {
      PhysiologyV7Lifecycle: { createdAt: "zoned-timestamp", updatedAt: "zoned-timestamp" },
    };
    const firstRun = deriveDatabaseClockTransitions(
      [{ table: "PhysiologyV7Lifecycle", primaryKey: { profileId: 1 }, fields: {
        createdAt: "2026-11-23T12:00:00.000+00:00", updatedAt: "2026-11-23T12:00:00.000+00:00",
      } }],
      [{ table: "PhysiologyV7Lifecycle", primaryKey: { profileId: 1 }, fields: {
        createdAt: "2026-11-23T12:00:00.000+00:00", updatedAt: "2026-11-23T12:00:00.500+00:00",
      } }],
      policy,
    );
    const sameBehaviorAtDifferentWallTime = deriveDatabaseClockTransitions(
      [{ table: "PhysiologyV7Lifecycle", primaryKey: { profileId: 1 }, fields: {
        createdAt: "2026-11-23T13:00:00.000+00:00", updatedAt: "2026-11-23T13:00:00.000+00:00",
      } }],
      [{ table: "PhysiologyV7Lifecycle", primaryKey: { profileId: 1 }, fields: {
        createdAt: "2026-11-23T13:00:00.000+00:00", updatedAt: "2026-11-23T13:00:00.250+00:00",
      } }],
      policy,
    );
    const missingUpdate = deriveDatabaseClockTransitions(
      [{ table: "PhysiologyV7Lifecycle", primaryKey: { profileId: 1 }, fields: {
        createdAt: "2026-11-23T14:00:00.000+00:00", updatedAt: "2026-11-23T14:00:00.000+00:00",
      } }],
      [{ table: "PhysiologyV7Lifecycle", primaryKey: { profileId: 1 }, fields: {
        createdAt: "2026-11-23T14:00:00.000+00:00", updatedAt: "2026-11-23T14:00:00.000+00:00",
      } }],
      policy,
    );

    expect(firstRun).toEqual(sameBehaviorAtDifferentWallTime);
    expect(diffJson(firstRun, missingUpdate)).not.toEqual([]);
  });

  it("hashes deterministic UTF-8 evidence bytes", () => {
    expect(sha256("bodycast")).toBe("657591502281d028e9a9fa42440683414a98190f50ad7d4e52a3e674ddc53456");
  });

  it("requires each intentionally filtered shard case to pass in another required suite", () => {
    expect(aggregateSuiteCases([
      { suiteId: "shard-1", cases: [
        { file: "tests/a.test.ts", name: "keeps invariant", status: "passed" },
        { file: "tests/a.test.ts", name: "runs focused case", status: "skipped" },
      ] },
      { suiteId: "shard-2", cases: [
        { file: "tests/a.test.ts", name: "keeps invariant", status: "skipped" },
        { file: "tests/a.test.ts", name: "runs focused case", status: "passed" },
      ] },
    ])).toEqual([
      { file: "tests/a.test.ts", name: "keeps invariant", occurrence: 1, executedIn: ["shard-1"], filteredIn: ["shard-2"] },
      { file: "tests/a.test.ts", name: "runs focused case", occurrence: 1, executedIn: ["shard-2"], filteredIn: ["shard-1"] },
    ]);
    expect(aggregateSuiteCases([
      { suiteId: "parameterized", cases: [
        { file: "tests/a.test.ts", name: "rejects URL [REDACTED_DATABASE_URL]", status: "passed" },
        { file: "tests/a.test.ts", name: "rejects URL [REDACTED_DATABASE_URL]", status: "passed" },
      ] },
    ])).toEqual([
      {
        file: "tests/a.test.ts", name: "rejects URL [REDACTED_DATABASE_URL]", occurrence: 1,
        executedIn: ["parameterized"], filteredIn: [],
      },
      {
        file: "tests/a.test.ts", name: "rejects URL [REDACTED_DATABASE_URL]", occurrence: 2,
        executedIn: ["parameterized"], filteredIn: [],
      },
    ]);
    expect(() => aggregateSuiteCases([
      { suiteId: "all", cases: [{ file: "tests/a.test.ts", name: "skipped sentinel", status: "skipped" }] },
    ])).toThrow(/did not pass/);
    expect(() => aggregateSuiteCases([
      { suiteId: "all", cases: [{ file: "tests/a.test.ts", name: "todo sentinel", status: "todo" }] },
    ])).toThrow(/failure, todo, or unknown status/);
  });
});
