import { describe, expect, it } from "vitest";
import manifest from "../fixtures/refactor-comparator/invariants-v1.json";
import type { ComparatorClockFieldPolicy } from "../../scripts/refactor/comparator-core.mjs";
import {
  aggregateSuiteCases,
  assertAdditiveManifestExtension,
  assertApprovedMigrationInventory,
  assertApprovedV7DeltaEvidence,
  APPROVED_V7_SOURCE_INVALIDATION_MIGRATION,
  normalizeApprovedV7AuthSuiteLifecycleDelta,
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
  it("allows only the exact appended V7 source-invalidation migration", () => {
    const base = [
      { name: "20261127120000_prior", checksum: "a".repeat(64) },
    ];
    const approved = {
      name: APPROVED_V7_SOURCE_INVALIDATION_MIGRATION.name,
      checksum: "b".repeat(64),
    };
    expect(assertApprovedMigrationInventory(base, base, undefined)).toBeNull();
    expect(assertApprovedMigrationInventory(
      base,
      [...base, approved],
      APPROVED_V7_SOURCE_INVALIDATION_MIGRATION.blob,
    )).toMatchObject({
      ...APPROVED_V7_SOURCE_INVALIDATION_MIGRATION,
      checksum: approved.checksum,
    });

    expect(() => assertApprovedMigrationInventory(
      base,
      [{ ...base[0]!, checksum: "c".repeat(64) }, approved],
      APPROVED_V7_SOURCE_INVALIDATION_MIGRATION.blob,
    )).toThrow(/changed or reordered a frozen migration/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, { name: "20261128120001_unapproved", checksum: "d".repeat(64) }],
      APPROVED_V7_SOURCE_INVALIDATION_MIGRATION.blob,
    )).toThrow(/unapproved or backdated/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, approved, { name: "20261129120000_second", checksum: "e".repeat(64) }],
      APPROVED_V7_SOURCE_INVALIDATION_MIGRATION.blob,
    )).toThrow(/exactly one/);
    expect(() => assertApprovedMigrationInventory(
      base,
      [...base, approved],
      "0".repeat(40),
    )).toThrow(/exact owner-approved/);
  });

  it("accepts only the exact profile-routing V7 delta and keeps source rows byte-equivalent", () => {
    const kinds = [
      ["DailyHealthData", "2098-02-03", 900001],
      ["HealthSyncSnapshot", "2098-02-04", 900002],
      ["Workout", "2098-02-05", 900004],
    ] as const;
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
    const observation = (kind: string, sourceDate: string, id: number, side: "before" | "candidate") => {
      const rawSource = kind === "Workout"
        ? {
          id,
          profileId: 2,
          dailyHealthDataId: 900003,
          sourceIdentity: "refactor:v7-approved-delta:workout",
          type: "Walk",
          rawPayload: { fixture: "v7-approved-delta", kind },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        }
        : {
          id,
          profileId: 2,
          date: sourceDate,
          rawPayload: { fixture: "v7-approved-delta", kind },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
      const profileOne = initialState(1);
      const sourceProfile = initialState(2);
      const changed = (state: ReturnType<typeof initialState>) => ({
        state: { ...state, staleFromDate: sourceDate, invalidationGeneration: 1 },
        updatedAtChanged: true,
      });
      const unchanged = (state: ReturnType<typeof initialState>) => ({ state, updatedAtChanged: false });
      return {
        kind,
        sourceDate,
        rawSource,
        rawFingerprint: sha256(stableJson(rawSource)),
        profileOne: {
          initial: { state: profileOne, updatedAt: "2026-01-01T00:00:00.000Z" },
          after: side === "before" ? changed(profileOne) : unchanged(profileOne),
        },
        sourceProfile: {
          initial: { state: sourceProfile, updatedAt: "2026-01-01T00:00:00.000Z" },
          after: side === "candidate" ? changed(sourceProfile) : unchanged(sourceProfile),
        },
      };
    };
    const before = kinds.map(([kind, date, id]) => observation(kind, date, id, "before"));
    const candidate = kinds.map(([kind, date, id]) => observation(kind, date, id, "candidate"));
    expect(assertApprovedV7DeltaEvidence(before, candidate)).toMatchObject({
      status: "PASS",
      migration: APPROVED_V7_SOURCE_INVALIDATION_MIGRATION,
      sourceCases: kinds.map(([kind, date]) => ({ kind, date, rawUnchanged: true })),
    });

    const changedRaw = structuredClone(candidate);
    const changedRawSource = changedRaw[0]!.rawSource as { rawPayload: Record<string, unknown> };
    changedRawSource.rawPayload = { ...changedRawSource.rawPayload, marker: "changed" };
    expect(() => assertApprovedV7DeltaEvidence(before, changedRaw)).toThrow(/changed raw DailyHealthData/);

    const changedFingerprint = structuredClone(candidate);
    changedFingerprint[0]!.rawFingerprint = "0".repeat(64);
    expect(() => assertApprovedV7DeltaEvidence(before, changedFingerprint)).toThrow(/fingerprint is invalid or changed/);

    const extraObservationField = structuredClone(candidate);
    (extraObservationField[0] as Record<string, unknown>).approved = true;
    expect(() => assertApprovedV7DeltaEvidence(before, extraObservationField)).toThrow(/unsupported fields/);

    const wrongSourceDate = structuredClone(candidate);
    wrongSourceDate[0]!.sourceDate = "2098-02-02";
    expect(() => assertApprovedV7DeltaEvidence(before, wrongSourceDate)).toThrow(/source ordering or affected date/);

    const wrongProfile = structuredClone(candidate);
    wrongProfile[1]!.profileOne.after = {
      state: { ...wrongProfile[1]!.profileOne.initial.state, staleFromDate: "2098-02-04", invalidationGeneration: 1 },
      updatedAtChanged: true,
    };
    expect(() => assertApprovedV7DeltaEvidence(before, wrongProfile)).toThrow(/unexpected profile or lifecycle field/);

    const collateralField = structuredClone(candidate);
    const collateralState = collateralField[2]!.sourceProfile.after.state as Record<string, unknown>;
    collateralState.currentThroughDate = "2098-02-05";
    expect(() => assertApprovedV7DeltaEvidence(before, collateralField)).toThrow(/unexpected profile or lifecycle field/);

    expect(() => assertApprovedV7DeltaEvidence(before, candidate.slice(0, 2))).toThrow(/missing or contains extra/);
  });

  it("normalizes only the exact legacy Profile 1 lifecycle artifact in the frozen Auth suite", () => {
    const emptyLifecycle = (): { tables: { PhysiologyV7Lifecycle: { count: number; primaryKey: string[]; rows: string[] } } } => ({
      tables: { PhysiologyV7Lifecycle: { count: 0, primaryKey: ["profileId"], rows: [] } },
    });
    const beforeFinal = emptyLifecycle();
    beforeFinal.tables.PhysiologyV7Lifecycle = {
      count: 1,
      primaryKey: ["profileId"],
      rows: [JSON.stringify({
        profileId: 1,
        staleFromDate: "2046-06-17",
        invalidationGeneration: 8,
        currentThroughDate: null,
        stateVersion: "bodycast-physiology-v7-state-v3",
        sourceNormalizationVersion: "bodycast-v7-source-normalization-1",
        dailyRuntimeVersion: "bodycast-physiology-daily-runtime-v7-1",
        rangeRebuildVersion: "bodycast-physiology-range-rebuild-v7-1",
        rebuildServiceVersion: "bodycast-physiology-v7-rebuild-service-1",
        createdAt: "2026-11-28T21:30:51.686+00:00",
        updatedAt: "2026-11-28T21:30:53.889+00:00",
        productionStaleFromDate: null,
        productionPublishedGeneration: null,
        unifiedPublishedGeneration: null,
        unifiedTargetRevision: "unified-experimental-physiology-state-v3-relative-muscle-daily-cumulative-diagnostics",
        unifiedRolloutEpoch: 0,
        unifiedPublishedRolloutEpoch: null,
        unifiedPublicationBlockedFromDate: null,
        unifiedPublicationBlockedSource: null,
      })],
    };
    const candidateFinal = emptyLifecycle();
    const input = {
      beforeInitial: emptyLifecycle(),
      candidateInitial: emptyLifecycle(),
      beforeFinal,
      candidateFinal,
      startAnchor: "2026-11-28T21:30:45.044052Z",
      endAnchor: "2026-11-28T21:30:54.107358Z",
    };
    const normalized = normalizeApprovedV7AuthSuiteLifecycleDelta(input);
    expect(normalized.evidence).toMatchObject({
      status: "PASS",
      suite: "postgres-auth-multiuser",
      profileId: 1,
      staleFromDate: "2046-06-17",
      invalidationGeneration: 8,
      candidateLifecycleRowsAfterTestCleanup: 0,
    });
    expect(normalized.before).toMatchObject({ tables: { PhysiologyV7Lifecycle: { count: 0, rows: [] } } });
    expect(normalized.candidate).toEqual(candidateFinal);

    const collateralCandidate = structuredClone(input);
    collateralCandidate.candidateFinal.tables.PhysiologyV7Lifecycle = {
      count: 1,
      primaryKey: ["profileId"],
      rows: [JSON.stringify({ profileId: 2 })],
    };
    expect(() => normalizeApprovedV7AuthSuiteLifecycleDelta(collateralCandidate))
      .toThrow(/only the exact legacy Profile 1 artifact/);

    const wrongState = structuredClone(input);
    const row = JSON.parse(wrongState.beforeFinal.tables.PhysiologyV7Lifecycle.rows[0]!) as Record<string, unknown>;
    row.invalidationGeneration = 9;
    wrongState.beforeFinal.tables.PhysiologyV7Lifecycle.rows[0] = JSON.stringify(row);
    expect(() => normalizeApprovedV7AuthSuiteLifecycleDelta(wrongState))
      .toThrow(/exact legacy Profile 1 invalidation state/);

    const initialArtifact = structuredClone(input);
    initialArtifact.beforeInitial.tables.PhysiologyV7Lifecycle = beforeFinal.tables.PhysiologyV7Lifecycle;
    expect(() => normalizeApprovedV7AuthSuiteLifecycleDelta(initialArtifact))
      .toThrow(/empty initial lifecycle table/);

    const timestampOutsideWindow = structuredClone(input);
    const oldRow = JSON.parse(timestampOutsideWindow.beforeFinal.tables.PhysiologyV7Lifecycle.rows[0]!) as Record<string, unknown>;
    oldRow.updatedAt = "2026-11-28T21:31:00.000Z";
    timestampOutsideWindow.beforeFinal.tables.PhysiologyV7Lifecycle.rows[0] = JSON.stringify(oldRow);
    expect(() => normalizeApprovedV7AuthSuiteLifecycleDelta(timestampOutsideWindow))
      .toThrow(/timestamps fall outside/);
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
      ["postgresql://bodycast_test_runner:test@127.0.0.1:55436/bodycast_training_postcommit_test", { host: "127.0.0.1", port: 55436, database: "bodycast_training_postcommit_test", role: "bodycast_test_runner" }, "test"],
      ["postgresql://bodycast_refactor_before_test_runner:test@127.0.0.1:55436/bodycast_refactor_before_test", beforeTarget, "production"],
    ] as const;
    for (const [url, expected, mode] of invalidUrls) {
      expect(() => validateComparatorDatabaseUrl(url, expected, mode)).toThrow();
    }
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
