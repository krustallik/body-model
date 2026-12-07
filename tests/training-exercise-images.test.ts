import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import {
  knownExerciseImageCatalogNames,
  resolveExerciseImageAlt,
  resolveExerciseImageSrc,
} from "@/app/training/exercise-images";
import { EXERCISE_PICKER_CATEGORIES } from "@/app/training/exercise-picker-catalog";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";

describe("exercise image catalog mapping", () => {
  it("maps by stable ExerciseCatalog name, not index", () => {
    expect(resolveExerciseImageSrc({
      catalogName: "Жим гантелей на похилій лаві вгору (30°)",
    })).toBe("/training/exercises/incline-dumbbell-press-30.jpg");

    expect(resolveExerciseImageSrc({
      snapshotExerciseName: "Гіперекстензія",
    })).toBe("/training/exercises/hyperextension.jpg");
  });

  it("resolves active sessions by stable key when their snapshot name is localized", () => {
    expect(resolveExerciseImageSrc({
      stableKey: "incline_dumbbell_press_30deg",
      snapshotExerciseName: "30° incline dumbbell press",
    })).toBe("/training/exercises/incline-dumbbell-press-30.jpg");
    expect(resolveExerciseImageSrc({
      stableKey: "front_foot_elevated_split_squat",
      snapshotExerciseName: "Front-foot-elevated split squat",
    })).toBe("/training/exercises/front-foot-elevated-split-squat.png");
    const pushupImage = resolveExerciseImageSrc({
      stableKey: "pushup_handles",
      snapshotExerciseName: "Push-up on handles",
    });
    expect(pushupImage).toBe("/training/exercises/push-up-on-handles.jpg");
    expect(existsSync(join(process.cwd(), "public", "training", "exercises", "push-up-on-handles.jpg"))).toBe(true);
  });

  it("returns null when no image exists (no broken placeholder)", () => {
    expect(resolveExerciseImageSrc({
      snapshotExerciseName: "Unknown custom lift",
    })).toBeNull();
  });

  it("covers every canonical catalog exercise and resolves the supplied images", () => {
    expect(knownExerciseImageCatalogNames()).toHaveLength(56);
    const expected = [
      ["Болгарські присідання з упором задньої ноги на лаву", "bulgarian-split-squat.png"],
      ["Випади вперед", "forward-dumbbell-lunge.png"],
      ["Присідання з гантеллю в руках", "goblet-squat.png"],
      ["Прямі скручування з гантеллю на прес", "dumbbell-crunch.png"],
      ["Бокові скручування з гантеллю на прес", "dumbbell-russian-twist.png"],
      ["Спліт-присідання з піднятою передньою стопою", "front-foot-elevated-split-squat.png"],
      ["Румунська тяга (Romanian Deadlift)", "romanian-deadlift.png"],
      ["Згинання ніг із нижнім блоком", "cable-leg-curl.png"],
      ["Підйом таза зі штангою (Hip Thrust)", "barbell-hip-thrust.png"],
      ["Відведення ноги назад із нижнім блоком", "cable-glute-kickback.png"],
      ["Підйоми на носок стоячи на одній нозі", "single-leg-standing-calf-raise.png"],
      ["Підйоми на носок сидячи", "seated-calf-raise.png"],
      ["Приведення ноги на нижньому блоці", "cable-hip-adduction.png"],
      ["Відведення ноги вбік на нижньому блоці", "cable-hip-abduction.png"],
    ] as const;
    for (const [name, file] of expected) {
      expect(resolveExerciseImageSrc({ catalogName: name })).toBe(`/training/exercises/${file}`);
      expect(resolveExerciseImageSrc({ snapshotExerciseName: name })).toBe(`/training/exercises/${file}`);
      expect(existsSync(join(process.cwd(), "public", "training", "exercises", file))).toBe(true);
    }
  });

  it("has a real image file for every canonical exercise and picker category", () => {
    for (const exercise of CANONICAL_EXERCISE_IDENTITIES) {
      const image = resolveExerciseImageSrc({ stableKey: exercise.stableKey, catalogName: exercise.displayName });
      expect(image, exercise.stableKey).not.toBeNull();
      expect(existsSync(join(process.cwd(), "public", image!.replace(/^\//, ""))), exercise.stableKey).toBe(true);
    }
    for (const category of EXERCISE_PICKER_CATEGORIES) {
      expect(existsSync(join(process.cwd(), "public", category.imageSrc.replace(/^\//, ""))), category.id).toBe(true);
    }
  });

  it("maps the six knee-friendly variants to distinct optimized images and localized alt text", () => {
    const expected = [
      ["chair_sit_to_stand", "Вставання зі стільця", "chair-sit-to-stand.webp"],
      ["standing_hip_abduction_short_loop_band", "Відведення стегна стоячи з короткою еластичною петлею", "standing-hip-abduction-short-loop.webp"],
      ["side_lying_hip_abduction_short_loop_band", "Відведення стегна лежачи на боці з короткою еластичною петлею", "side-lying-hip-abduction-short-loop.webp"],
      ["supported_shallow_reverse_lunge", "Неглибокий зворотний випад з опорою", "supported-shallow-reverse-lunge.webp"],
      ["seated_knee_extension_self_resisted_loop_band", "Розгинання коліна сидячи з опором короткої петлі іншою ногою", "seated-self-resisted-knee-extension.webp"],
      ["supported_standing_calf_raise", "Підйом на носки стоячи з опорою", "supported-standing-calf-raise.webp"],
    ] as const;
    const imagePaths = new Set<string>();
    for (const [stableKey, catalogName, file] of expected) {
      const path = `/training/exercises/${file}`;
      imagePaths.add(path);
      expect(resolveExerciseImageSrc({ stableKey, catalogName })).toBe(path);
      expect(resolveExerciseImageSrc({ catalogName })).toBe(path);
      expect(existsSync(join(process.cwd(), "public", path.replace(/^\//, "")))).toBe(true);
      expect(resolveExerciseImageAlt({ stableKey, catalogName, uk: true }).length).toBeGreaterThan(0);
      expect(resolveExerciseImageAlt({ stableKey, catalogName, uk: false }).length).toBeGreaterThan(0);
    }
    expect(imagePaths.size).toBe(6);
  });

  it("maps the barbell wrist curl and band-assisted pull-up to localized anatomical photo assets", () => {
    const expected = [
      ["barbell_wrist_curl", "Згинання кисті зі штангою", "barbell-wrist-curl.svg"],
      ["band_assisted_pull_up", "Підтягування з допомогою гумової стрічки", "band-assisted-pull-up.svg"],
    ] as const;
    for (const [stableKey, catalogName, file] of expected) {
      const path = `/training/exercises/${file}`;
      expect(resolveExerciseImageSrc({ stableKey, catalogName })).toBe(path);
      expect(existsSync(join(process.cwd(), "public", path.replace(/^\//, "")))).toBe(true);
      expect(resolveExerciseImageAlt({ stableKey, catalogName, uk: true }).length).toBeGreaterThan(0);
      expect(resolveExerciseImageAlt({ stableKey, catalogName, uk: false }).length).toBeGreaterThan(0);
    }
  });

  it("keeps the existing image routes while embedding the reviewed photographic exercise assets", () => {
    for (const file of ["barbell-wrist-curl.svg", "band-assisted-pull-up.svg"]) {
      const svg = readFileSync(join(process.cwd(), "public", "training", "exercises", file), "utf8");
      const embeddedImage = svg.match(/href="data:image\/jpeg;base64,([A-Za-z0-9+/=]+)"/);
      expect(embeddedImage, file).not.toBeNull();
      expect(embeddedImage?.[1].length, file).toBeGreaterThan(20_000);
      expect(svg).toContain("width=\"768\"");
      expect(svg).toContain("height=\"768\"");
    }
  });

  it("keeps the six new exercise illustrations monochrome and consistently sized", async () => {
    const files = [
      "chair-sit-to-stand.webp",
      "standing-hip-abduction-short-loop.webp",
      "side-lying-hip-abduction-short-loop.webp",
      "supported-shallow-reverse-lunge.webp",
      "seated-self-resisted-knee-extension.webp",
      "supported-standing-calf-raise.webp",
    ];

    for (const file of files) {
      const { data, info } = await sharp(join(process.cwd(), "public", "training", "exercises", file))
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info.width, file).toBe(768);
      expect(info.height, file).toBe(768);
      let maxChannelDifference = 0;
      for (let index = 0; index < data.length; index += info.channels) {
        maxChannelDifference = Math.max(maxChannelDifference,
          Math.abs(data[index] - data[index + 1]),
          Math.abs(data[index + 1] - data[index + 2]),
        );
      }
      expect(maxChannelDifference, file).toBeLessThanOrEqual(1);
    }
  });
});
