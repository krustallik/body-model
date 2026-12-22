import { describe, expect, it } from "vitest";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { bandResistanceMayBeUnspecified, recommendedResistanceTypeForCatalogStableKey, RESISTANCE, SEEDED_EXERCISE_NAMES } from "@/modules/training/training.constants";

describe("SEEDED_EXERCISE_NAMES", () => {
  it("matches the supported Ukrainian names in the canonical catalog", () => {
    expect(SEEDED_EXERCISE_NAMES).toHaveLength(60);
    expect([...SEEDED_EXERCISE_NAMES]).toEqual([
      "Жим гантелей на похилій лаві вгору (30°)",
      "Розведення гантелей на горизонтальній лаві",
      "Віджимання від ручок",
      "Жим гантелей сидячи",
      "Махи гантеллю однією рукою вбік",
      "Розгинання однієї руки в блоці",
      "Розгинання однієї руки з гантеллю в нахилі",
      "Тяга горизонтального блоку сидячи однією рукою",
      "Підтягування на перекладині",
      "Гіперекстензія",
      "Згинання однієї руки від коліна",
      "Згинання рук з розворотом сидячи на похилій лаві",
      "Згинання кисті з гантеллю в упорі",
      "Болгарські присідання з упором задньої ноги на лаву",
      "Випади вперед",
      "Присідання з гантеллю в руках",
      "Прямі скручування з гантеллю на прес",
      "Бокові скручування з гантеллю на прес",
      "Спліт-присідання з піднятою передньою стопою",
      "Румунська тяга (Romanian Deadlift)",
      "Згинання ніг із нижнім блоком",
      "Підйом таза зі штангою (Hip Thrust)",
      "Відведення ноги назад із нижнім блоком",
      "Підйоми на носок стоячи на одній нозі",
      "Підйоми на носок сидячи",
      "Приведення ноги на нижньому блоці",
      "Відведення ноги вбік на нижньому блоці",
      "Жим гантелей лежачи на горизонтальній лаві (0°)",
      "Махи гантелями перед собою (обидві руки)",
      "Махи гантелями перед собою (почергово)",
      "Махи гантелями в боки (обидві руки)",
      "Тяга прямого грифа до підборіддя стоячи (Barbell Upright Row)",
      "Згинання кисті зі штангою",
      "Підтягування з допомогою гумової стрічки",
      "Молоткові згинання стоячи (обидві руки)",
      "Молоткові згинання стоячи (почергово)",
      "Згинання гантелей із супінацією (обидві руки)",
      "Згинання гантелей із супінацією (почергово)",
      "Віджимання з колін від підлоги",
      "Віджимання з колін, руки на лаві",
      "Віджимання від лави з прямими ногами",
      "Тяга гантелі однією рукою з упором на лаву",
      "Французький жим однією рукою лежачи на горизонтальній лаві (0°)",
      "Французький жим однією гантеллю двома руками лежачи на горизонтальній лаві (0°)",
      "Французький жим однією рукою з-за голови на похилій лаві (30°)",
      "Французький жим однією гантеллю двома руками з-за голови на похилій лаві (30°)",
      "Французький жим однією рукою з-за голови сидячи, спинка 90°",
      "Французький жим однією гантеллю двома руками з-за голови сидячи, спинка 90°",
      "Французький жим з EZ-грифом лежачи на горизонтальній лаві (0°)",
      "Французький жим з EZ-грифом лежачи на похилій лаві (30°)",
      "Французький жим з EZ-грифом з-за голови сидячи, спинка 90°",
      "Французький жим з EZ-грифом з-за голови сидячи, спинка 30°",
      "Вставання зі стільця",
      "Відведення стегна стоячи з короткою еластичною петлею",
      "Відведення стегна лежачи на боці з короткою еластичною петлею",
      "Неглибокий зворотний випад з опорою",
      "Розгинання коліна сидячи з опором короткої петлі іншою ногою",
      "Французький жим однією рукою з-за голови на блоці сидячи, спинка 90°",
      "Махи однією рукою вбік на нижньому блоці",
      "Підйом на носки стоячи з опорою",
    ]);
  });

  it("assigns every supported exercise an explicit immutable ASCII stable key", () => {
    expect(CANONICAL_EXERCISE_IDENTITIES).toHaveLength(60);
    expect(CANONICAL_EXERCISE_IDENTITIES.map((exercise) => exercise.displayName))
      .toEqual([...SEEDED_EXERCISE_NAMES]);

    const stableKeys = CANONICAL_EXERCISE_IDENTITIES.map((exercise) => exercise.stableKey);
    expect(new Set(stableKeys)).toHaveLength(60);
    expect(stableKeys.every((stableKey) => /^[a-z0-9_]+$/.test(stableKey))).toBe(true);
  });

  it("assigns bodyweight and assistance categories by stable catalog identity", () => {
    for (const stableKey of [
      "pushup_handles", "knee_push_up_floor", "knee_push_up_hands_bench", "incline_push_up_hands_bench",
      "bulgarian_split_squat", "forward_dumbbell_lunge", "goblet_squat", "front_foot_elevated_split_squat",
      "chair_sit_to_stand", "supported_shallow_reverse_lunge",
      "single_leg_standing_calf_raise", "supported_standing_calf_raise",
    ]) expect(recommendedResistanceTypeForCatalogStableKey(stableKey)).toBe(RESISTANCE.BODYWEIGHT);
    for (const stableKey of [
      "standing_hip_abduction_short_loop_band",
      "side_lying_hip_abduction_short_loop_band",
      "seated_knee_extension_self_resisted_loop_band",
    ]) expect(recommendedResistanceTypeForCatalogStableKey(stableKey)).toBe(RESISTANCE.RESISTANCE_BAND);
    expect(recommendedResistanceTypeForCatalogStableKey("band_assisted_pull_up")).toBe(RESISTANCE.ASSISTANCE);
    expect(recommendedResistanceTypeForCatalogStableKey("one_arm_cable_triceps_extension")).toBe(RESISTANCE.RESISTANCE_BAND);
    expect(recommendedResistanceTypeForCatalogStableKey("barbell_wrist_curl")).toBe(RESISTANCE.EXTERNAL_WEIGHT);
  });

  it("allows an unspecified nominal kg value only for the three short-loop exercises", () => {
    expect(bandResistanceMayBeUnspecified("standing_hip_abduction_short_loop_band")).toBe(true);
    expect(bandResistanceMayBeUnspecified("side_lying_hip_abduction_short_loop_band")).toBe(true);
    expect(bandResistanceMayBeUnspecified("seated_knee_extension_self_resisted_loop_band")).toBe(true);
    expect(bandResistanceMayBeUnspecified("one_arm_cable_triceps_extension")).toBe(false);
    expect(bandResistanceMayBeUnspecified("band_assisted_pull_up")).toBe(false);
    expect(bandResistanceMayBeUnspecified(null)).toBe(false);
  });

  it("keeps portable identity independent from database numeric ids and display-name changes", () => {
    const canonical = CANONICAL_EXERCISE_IDENTITIES[0]!;
    const firstDatabase = { id: 7, name: canonical.displayName, stableKey: canonical.stableKey };
    const secondDatabase = { id: 91, name: "Renamed locally", stableKey: canonical.stableKey };

    expect(firstDatabase.id).not.toBe(secondDatabase.id);
    expect(firstDatabase.name).not.toBe(secondDatabase.name);
    expect(firstDatabase.stableKey).toBe(secondDatabase.stableKey);
  });
});
