import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { recordRefactorObservation } from "./refactor-comparator/capture";
import { resolveExerciseInfo } from "@/app/training/exercise-info";
import { resolveExerciseImageSrc } from "@/app/training/exercise-images";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { BODY_MAP_MEMBERSHIP_V2 } from "@/modules/training/body-map-catalog-v2";
import {
  buildExerciseAnatomySnapshotV1,
  exerciseMappingSnapshotWithAnatomyV1,
} from "@/modules/training/exercise-anatomy-mapping-v1";
import {
  EXERCISE_ANATOMY_MAPPING_REGISTRY_V3,
  EXERCISE_ANATOMY_MAPPING_V3_LEGACY_VERSION,
  EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
  EXERCISE_ANATOMY_MAPPING_V3_VERSION,
  buildExerciseAnatomySnapshotV3,
  parseExerciseAnatomySnapshotV3,
  validateExerciseAnatomyMappingRegistryV3,
} from "@/modules/training/exercise-anatomy-mapping-v3";
import { resolveBodyMapExerciseMappingV3 } from "@/modules/training/resolve-body-map-exercise-mapping-v3";
import { projectExerciseAnatomyToBodyMapV2, projectStoredExerciseMappingToBodyMapV2 } from "@/modules/training/body-map-training-exposure-v2";
import { buildExerciseMuscleMappingSnapshotV7 } from "@/model/physiology-v7/exercise-muscle-mapping-v7";

type PublicManifest = {
  anatomyCoverage: Array<{
    anatomyId: string;
    visualAvailability: string;
    representedMeshIds: string[];
  }>;
};

const publicManifest = JSON.parse(readFileSync(
  resolve(process.cwd(), "public/body-map/bodyparts3d-v3/manifest.json"),
  "utf8",
)) as PublicManifest;

describe("complete exercise-to-Body Map anatomy mapping v3", () => {
  it("keeps the read-only registry Map interface enumerable through forEach", () => {
    const visited = new Map<string, string>();
    EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.forEach((value, key, map) => {
      expect(map).toBe(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3);
      visited.set(key, value.stableKey);
    });

    expect(visited.size).toBe(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.size);
    expect(visited.get("hyperextension")).toBe("hyperextension");
  });

  it("maps every canonical local exercise to primary anatomy represented by the actual 3D manifest", () => {
    expect(validateExerciseAnatomyMappingRegistryV3()).toEqual([]);
    expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.size).toBe(CANONICAL_EXERCISE_IDENTITIES.length);

    for (const { stableKey } of CANONICAL_EXERCISE_IDENTITIES) {
      const mapping = EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get(stableKey)!;
      expect(mapping.targets.some(({ role }) => role === "primary-mover"), stableKey).toBe(true);

      for (const target of mapping.targets) {
        const visual = publicManifest.anatomyCoverage.find(({ anatomyId }) => anatomyId === target.anatomyId);
        expect(visual, `${stableKey} -> ${target.anatomyId} must exist in the public anatomy map`).toBeDefined();
        expect(visual?.visualAvailability, `${stableKey} -> ${target.anatomyId}`).toBe("represented");
        expect(visual?.representedMeshIds.length, `${stableKey} -> ${target.anatomyId}`).toBeGreaterThan(0);
        expect(BODY_MAP_MEMBERSHIP_V2.some(({ anatomyId }) => anatomyId === target.anatomyId), `${stableKey} -> ${target.anatomyId}`).toBe(true);
      }

      const projection = projectExerciseAnatomyToBodyMapV2("audit-set", {
        stableKey: mapping.stableKey,
        mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_VERSION,
        targets: mapping.targets,
      });
      expect(projection.length, `${stableKey} must project onto at least one real Body Map group`).toBeGreaterThan(0);
      for (const target of mapping.targets) {
        expect(projection.some((row) => row.anatomyId === target.anatomyId
          && row.exposure === (target.role === "primary-mover" ? "direct" : "indirect")), `${stableKey} -> ${target.anatomyId}`).toBe(true);
      }
    }
  });

  it("maps practical assistant regions for the four previously unsupported groups", () => {
    const expected = [
      { stableKey: "bulgarian_split_squat", anatomyId: "anterior_lower_leg_compartment" },
      { stableKey: "bulgarian_split_squat", anatomyId: "lateral_lower_leg_compartment" },
      { stableKey: "one_arm_seated_cable_row", anatomyId: "rotator_cuff" },
      { stableKey: "flat_dumbbell_bench_press", anatomyId: "rotator_cuff" },
      { stableKey: "pushup_handles", anatomyId: "serratus_anterior" },
      { stableKey: "seated_dumbbell_press", anatomyId: "serratus_anterior" },
    ] as const;

    for (const { stableKey, anatomyId } of expected) {
      expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get(stableKey)?.targets,
        `${stableKey} should cover ${anatomyId}`).toContainEqual({ anatomyId, role: "secondary-mover", coverage: "partial" });
    }
    expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get("single_leg_standing_calf_raise")?.targets).toEqual(expect.arrayContaining([
      { anatomyId: "gastrocnemius_medial_head", role: "primary-mover", coverage: "partial" },
      { anatomyId: "gastrocnemius_lateral_head", role: "primary-mover", coverage: "partial" },
    ]));
    expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get("seated_calf_raise")?.targets).toContainEqual({
      anatomyId: "soleus", role: "primary-mover", coverage: "partial",
    });
    expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get("cable_hip_abduction")?.targets).toEqual([
      { anatomyId: "hip_abductor_region", role: "primary-mover", coverage: "partial" },
    ]);
  });

  it("keeps exercise-detail primary/secondary copy available for every canonical catalog row", () => {
    for (const { stableKey, displayName } of CANONICAL_EXERCISE_IDENTITIES) {
      expect(resolveExerciseInfo({ catalogName: displayName }), `${stableKey} should have exercise muscle details`).not.toBeNull();
    }
  });

  it("projects existing hyperextension history through the current mapping without rewriting its legacy snapshot", () => {
    const legacySnapshot = {
      ...buildExerciseMuscleMappingSnapshotV7("hyperextension"),
      anatomyMappingSnapshotV1: buildExerciseAnatomySnapshotV1("hyperextension"),
    };
    const before = structuredClone(legacySnapshot);
    const projected = projectStoredExerciseMappingToBodyMapV2("old-hyperextension-set", legacySnapshot);
    recordRefactorObservation("BODYMAP-MAPPING-V3-01/legacy-projection", {
      legacySnapshotBefore: before,
      projected,
      legacySnapshotAfter: legacySnapshot,
    });

    expect(projected).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupId: "spinal_extensors", anatomyId: "erector_spinae", exposure: "direct" }),
      expect.objectContaining({ groupId: "gluteals", anatomyId: "gluteus_maximus", exposure: "direct" }),
      expect.objectContaining({ groupId: "hamstrings", anatomyId: "hamstrings", exposure: "direct" }),
    ]));
    expect(legacySnapshot).toEqual(before);
  });

  it("keeps V3 projection available when a combined record has a legacy unavailable V1 snapshot", () => {
    for (const stableKey of ["band_assisted_pull_up", "barbell_wrist_curl"] as const) {
      const legacyUnavailable = {
        ...buildExerciseAnatomySnapshotV1("legacy-unmapped-key"),
        stableKey,
      };
      const stored = {
        ...exerciseMappingSnapshotWithAnatomyV1(stableKey),
        anatomyMappingSnapshotV1: legacyUnavailable,
      };
      const storedBefore = structuredClone(stored);

      expect(resolveBodyMapExerciseMappingV3(stored)).toMatchObject({
        stableKey,
        mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_VERSION,
      });
      expect(stored).toEqual(storedBefore);
    }
  });

  it("keeps pull-up direct exposure limited to latissimus and preserves old v3 snapshots", () => {
    for (const stableKey of ["pull_up", "band_assisted_pull_up"] as const) {
      const current = EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get(stableKey)!;
      expect(current.mappingVersion).toBe(EXERCISE_ANATOMY_MAPPING_V3_VERSION);
      expect(current.targets.filter(({ role }) => role === "primary-mover").map(({ anatomyId }) => anatomyId)).toEqual([
        "latissimus_dorsi",
      ]);
      expect(current.targets.find(({ anatomyId }) => anatomyId === "trapezius_middle")?.role).toBe("secondary-mover");
    }

    const currentSnapshot = buildExerciseAnatomySnapshotV3("band_assisted_pull_up")!;
    const legacySnapshot = {
      ...currentSnapshot,
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_LEGACY_VERSION,
      targets: [
        { anatomyId: "latissimus_dorsi", role: "primary-mover", coverage: "partial" },
        { anatomyId: "trapezius_middle", role: "primary-mover", coverage: "partial" },
        ...["biceps_brachii", "brachialis", "brachioradialis", "forearm_flexor_region"].map((anatomyId) => ({
          anatomyId, role: "secondary-mover", coverage: "partial",
        })),
      ],
    };
    const legacyBefore = structuredClone(legacySnapshot);
    const resolved = resolveBodyMapExerciseMappingV3({ anatomyMappingSnapshotV3: legacySnapshot });
    expect(resolved).toMatchObject({
      stableKey: "band_assisted_pull_up",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_VERSION,
      targets: expect.arrayContaining([
        { anatomyId: "latissimus_dorsi", role: "primary-mover", coverage: "partial" },
        { anatomyId: "trapezius_middle", role: "secondary-mover", coverage: "partial" },
      ]),
    });
    expect(legacySnapshot).toEqual(legacyBefore);
  });

  it("parses previous-version snapshots for unchanged exercises and rejects array movement metadata", () => {
    const currentSnapshot = buildExerciseAnatomySnapshotV3("hyperextension")!;
    const previousSnapshot = {
      ...currentSnapshot,
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
    };

    expect(parseExerciseAnatomySnapshotV3(previousSnapshot)).toMatchObject({
      stableKey: "hyperextension",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
      targets: currentSnapshot.targets,
    });
    expect(parseExerciseAnatomySnapshotV3({ ...currentSnapshot, movementConvention: [] })).toBeNull();
  });

  it("resolves v3.1 stableKey snapshots through the expanded current crosswalk without rewriting them", () => {
    const previousSnapshot = {
      ...buildExerciseAnatomySnapshotV3("one_arm_seated_cable_row")!,
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
      targets: [
        { anatomyId: "latissimus_dorsi", role: "primary-mover", coverage: "partial" },
        { anatomyId: "trapezius_middle", role: "primary-mover", coverage: "partial" },
        { anatomyId: "rhomboid_region", role: "primary-mover", coverage: "partial" },
        { anatomyId: "biceps_brachii", role: "secondary-mover", coverage: "partial" },
        { anatomyId: "deltoid_posterior", role: "secondary-mover", coverage: "partial" },
      ],
    };
    const storedBefore = structuredClone(previousSnapshot);

    expect(parseExerciseAnatomySnapshotV3(previousSnapshot)).toMatchObject({
      stableKey: "one_arm_seated_cable_row",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
    });
    expect(resolveBodyMapExerciseMappingV3({ anatomyMappingSnapshotV3: previousSnapshot })).toMatchObject({
      stableKey: "one_arm_seated_cable_row",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_VERSION,
      targets: expect.arrayContaining([
        { anatomyId: "rotator_cuff", role: "secondary-mover", coverage: "partial" },
        { anatomyId: "forearm_extensor_region", role: "secondary-mover", coverage: "partial" },
      ]),
    });
    expect(previousSnapshot).toEqual(storedBefore);

    const previousAbduction = {
      ...buildExerciseAnatomySnapshotV3("cable_hip_abduction")!,
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
      targets: [
        { anatomyId: "gluteus_medius", role: "primary-mover", coverage: "partial" },
        { anatomyId: "gluteus_minimus", role: "primary-mover", coverage: "partial" },
        { anatomyId: "tensor_fasciae_latae", role: "primary-mover", coverage: "partial" },
      ],
    };
    expect(parseExerciseAnatomySnapshotV3(previousAbduction)).toMatchObject({
      stableKey: "cable_hip_abduction",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
      targets: previousAbduction.targets,
    });
  });

  it("uses owned exact-variant exercise illustrations and preserves the custom no-image fallback", () => {
    expect(resolveExerciseImageSrc({ stableKey: "barbell_wrist_curl", catalogName: "Згинання кисті зі штангою" })).toBe("/training/exercises/barbell-wrist-curl.svg");
    expect(resolveExerciseImageSrc({ stableKey: "band_assisted_pull_up", catalogName: "Підтягування з допомогою гумової стрічки" })).toBe("/training/exercises/band-assisted-pull-up.svg");
    for (const imagePath of ["/training/exercises/barbell-wrist-curl.svg", "/training/exercises/band-assisted-pull-up.svg"]) {
      expect(existsSync(resolve(process.cwd(), "public", imagePath.slice(1))), imagePath).toBe(true);
    }
    expect(resolveExerciseImageSrc({ snapshotExerciseName: "Unknown custom lift" })).toBeNull();
    expect(resolveExerciseInfo({ catalogName: "Згинання кисті зі штангою" })).toMatchObject({
      primaryMusclesUk: "згиначі передпліччя (широка група)",
    });
  });

  it("keeps arbitrary custom exercises unavailable instead of inferring by display name", () => {
    const custom = exerciseMappingSnapshotWithAnatomyV1("Присідання — QA без мапінгу");
    expect(projectStoredExerciseMappingToBodyMapV2("custom-set", custom)).toEqual([]);
  });

  it("fails closed when a present v3 snapshot is malformed", () => {
    const snapshot = exerciseMappingSnapshotWithAnatomyV1("hyperextension") as Record<string, unknown>;
    snapshot.anatomyMappingSnapshotV3 = { contractVersion: "wrong" };
    expect(projectStoredExerciseMappingToBodyMapV2("bad-set", snapshot)).toEqual([]);
  });
});
