import { describe, expect, it } from "vitest";
import { ADDITIONAL_CANONICAL_EXERCISES_WITHOUT_V7_MAPPING } from "@/modules/training/canonical-exercise-identity";
import { buildExerciseAnatomySnapshotV1 } from "@/modules/training/exercise-anatomy-mapping-v1";
import {
  approvedExerciseMuscleMappingCoverageV7,
  buildExerciseMuscleMappingSnapshotV7,
} from "@/model/physiology-v7/exercise-muscle-mapping-v7";

const kneeFriendlyExerciseKeys = [
  "chair_sit_to_stand",
  "standing_hip_abduction_short_loop_band",
  "side_lying_hip_abduction_short_loop_band",
  "supported_shallow_reverse_lunge",
  "seated_knee_extension_self_resisted_loop_band",
  "supported_standing_calf_raise",
] as const;

describe("knee-friendly catalog exercise physiology exclusions", () => {
  it("keeps new catalog identities outside the V7 physiology map", () => {
    expect(approvedExerciseMuscleMappingCoverageV7()).toEqual({
      expected: 15,
      mapped: 15,
      missingStableKeys: [],
    });
    for (const stableKey of kneeFriendlyExerciseKeys) {
      expect(ADDITIONAL_CANONICAL_EXERCISES_WITHOUT_V7_MAPPING).toContain(stableKey);
      expect(buildExerciseAnatomySnapshotV1(stableKey)).toMatchObject({
        availability: "unavailable",
        stableKey,
        reason: "unregistered-stable-key",
        targets: [],
      });
      expect(buildExerciseMuscleMappingSnapshotV7(stableKey)).toMatchObject({
        availability: "unavailable",
        stableKey,
        reason: "unregistered-stable-key",
        targets: [],
      });
    }
  });
});
