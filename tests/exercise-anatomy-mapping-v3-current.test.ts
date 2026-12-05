import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXERCISE_ANATOMY_MAPPING_REGISTRY_V3,
  EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION,
  EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
  EXERCISE_ANATOMY_MAPPING_V3_VERSION,
  buildExerciseAnatomySnapshotV3,
  parseExerciseAnatomySnapshotV3,
} from "@/modules/training/exercise-anatomy-mapping-v3";
import { resolveBodyMapExerciseMappingV3 } from "@/modules/training/resolve-body-map-exercise-mapping-v3";

type PublicManifest = {
  anatomyCoverage: Array<{
    anatomyId: string;
    visualRegionIds: string[];
    representedMeshIds: string[];
    descendantAnatomyIds: string[];
  }>;
  visualIdentity: {
    supportedRegions: Array<{
      visualRegionId: string;
      meshId: string;
      anatomyId: string;
      selectable: boolean;
    }>;
  };
};

const publicManifest = JSON.parse(readFileSync(
  resolve(process.cwd(), "public/body-map/bodyparts3d-v3/manifest.json"),
  "utf8",
)) as PublicManifest;

describe("current exercise-to-Body Map visual mapping", () => {
  it("maps the six knee-friendly variants to existing selectable anatomy targets", () => {
    const expected = {
      chair_sit_to_stand: ["quadriceps_femoris", "gluteus_maximus"],
      standing_hip_abduction_short_loop_band: ["hip_abductor_region"],
      side_lying_hip_abduction_short_loop_band: ["hip_abductor_region"],
      supported_shallow_reverse_lunge: ["quadriceps_femoris", "gluteus_maximus"],
      seated_knee_extension_self_resisted_loop_band: ["quadriceps_femoris"],
      supported_standing_calf_raise: ["calf_complex", "gastrocnemius_medial_head", "gastrocnemius_lateral_head"],
    } as const;
    for (const [stableKey, primaryTargets] of Object.entries(expected)) {
      const targets = EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get(stableKey as keyof typeof expected)?.targets ?? [];
      for (const anatomyId of primaryTargets) {
        expect(targets, `${stableKey} primary ${anatomyId}`).toContainEqual({ anatomyId, role: "primary-mover", coverage: "partial" });
      }
    }
    expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get("chair_sit_to_stand")?.targets).toContainEqual({ anatomyId: "hamstrings", role: "secondary-mover", coverage: "partial" });
    expect(EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get("supported_standing_calf_raise")?.targets).toContainEqual({ anatomyId: "soleus", role: "secondary-mover", coverage: "partial" });
  });

  it("routes practical supporting regions for lower leg, rotator cuff, and serratus", () => {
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

  it("resolves legacy stableKey snapshots through the expanded crosswalk without changing stored snapshots", () => {
    const previousSnapshot = {
      ...buildExerciseAnatomySnapshotV3("one_arm_seated_cable_row")!,
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION,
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
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION,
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
  });

  it("parses v3.0 cable hip-abduction snapshots and resolves them without rewriting stored targets", () => {
    const snapshot = {
      ...buildExerciseAnatomySnapshotV3("cable_hip_abduction")!,
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
      targets: [
        { anatomyId: "gluteus_medius", role: "primary-mover", coverage: "partial" },
        { anatomyId: "gluteus_minimus", role: "primary-mover", coverage: "partial" },
        { anatomyId: "tensor_fasciae_latae", role: "primary-mover", coverage: "partial" },
      ],
    };
    const storedBefore = structuredClone(snapshot);
    expect(parseExerciseAnatomySnapshotV3(snapshot)).toMatchObject({
      stableKey: "cable_hip_abduction",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION,
      targets: snapshot.targets,
    });
    expect(resolveBodyMapExerciseMappingV3({ anatomyMappingSnapshotV3: snapshot })).toMatchObject({
      stableKey: "cable_hip_abduction",
      mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_VERSION,
      targets: [{ anatomyId: "hip_abductor_region", role: "primary-mover", coverage: "partial" }],
    });
    expect(snapshot).toEqual(storedBefore);
  });

  it("resolves mapped anatomy visual regions and represented meshes to selectable manifest rows", () => {
    const supportedRegions = publicManifest.visualIdentity.supportedRegions;
    const regionsByMeshId = new Map(supportedRegions.map((region) => [region.meshId, region]));
    expect(regionsByMeshId.size).toBe(supportedRegions.length);

    for (const [stableKey, mapping] of EXERCISE_ANATOMY_MAPPING_REGISTRY_V3) {
      for (const target of mapping.targets) {
        const coverage = publicManifest.anatomyCoverage.find(({ anatomyId }) => anatomyId === target.anatomyId);
        expect(coverage, `${stableKey} -> ${target.anatomyId} needs public visual coverage`).toBeDefined();
        if (!coverage) continue;

        const descendants = new Set(coverage.descendantAnatomyIds);
        for (const meshId of coverage.representedMeshIds) {
          const region = regionsByMeshId.get(meshId);
          expect(region, `${stableKey} -> ${target.anatomyId} -> mesh ${meshId} must resolve`).toBeDefined();
          expect(region?.selectable, `${stableKey} -> ${target.anatomyId} -> mesh ${meshId}`).toBe(true);
          expect(coverage.visualRegionIds, `${stableKey} -> ${target.anatomyId} -> mesh ${meshId}`).toContain(region?.visualRegionId);
          expect(descendants.has(region?.anatomyId ?? ""), `${stableKey} -> ${target.anatomyId} -> mesh ${meshId}`).toBe(true);
        }

        for (const visualRegionId of coverage.visualRegionIds) {
          const selectableRegions = supportedRegions.filter((region) => region.visualRegionId === visualRegionId && region.selectable);
          expect(selectableRegions.length,
            `${stableKey} -> ${target.anatomyId} -> visual region ${visualRegionId}`).toBeGreaterThan(0);
          for (const region of selectableRegions) {
            expect(descendants.has(region.anatomyId),
              `${stableKey} -> ${target.anatomyId} -> visual region ${visualRegionId} -> ${region.anatomyId}`).toBe(true);
          }
        }
      }
    }
  });
});
