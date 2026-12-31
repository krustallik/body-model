/**
 * Where a person's data lives. `tests/account-data.test.ts` compares both lists with the schema, so a new table with
 * personal data fails there until someone decides how it is deleted and whether it belongs in the download.
 */

/**
 * Tables with a `profileId`, in the order they can be emptied: a row that points at another table goes first. Tables
 * that hang on one of these (sets, model days, accounting snapshots) are removed by the database together with it.
 * `PhysiologyV7Lifecycle` is last, because deleting the sources above writes to it.
 */
export const ACCOUNT_DELETE_ORDER = [
  "ActiveEnergyResolutionRevision",
  "ActiveEnergyCandidate",
  "ActiveEnergyEventAlias",
  "ActiveEnergyCanonicalEvent",
  "ActivationRollbackEntry",
  "StepperReconciliationCandidate",
  "StepperReconciliationGroup",
  "UnifiedExperimentalPhysiologyStateV2",
  "UnifiedExperimentalPhysiologyState",
  "ExperimentalSkeletalMuscleDeltaShadow",
  "ExperimentalCessationDetrainingShadow",
  "ExperimentalLocalHypertrophyResponseShadow",
  "ExperimentalFfmRetentionShadow",
  "ExperimentalGlycogenStateShadow",
  "ExperimentalGlycogenAssociatedWaterShadow",
  "ExperimentalGlycogenRepletionShadow",
  "ExperimentalFatWeightUncertaintyShadow",
  "FatWeightShadowV1Result",
  "PhysiologyV7ShadowDiagnostic",
  "PhysiologyV7DailyResult",
  "ModelEpisode",
  "ExperimentalStrengthEnergyShadow",
  "ExperimentalStrengthGlycogenDemandShadow",
  "ExperimentalTransientExerciseWaterShadow",
  "ExperimentalStepperActiveEnergyShadow",
  "ExperimentalStepperGlycogenDemandShadow",
  "StrengthSessionExercise",
  "StrengthDiarySession",
  "ProgramExercise",
  "TrainingProgram",
  "ExerciseCatalog",
  "Workout",
  "HealthMetricSample",
  "HeartRateSample",
  "RestingHeartRateSample",
  "SleepSegment",
  "HealthActivityInterval",
  "HealthSyncSnapshot",
  "HealthSyncAudit",
  "DailyHealthData",
  "WorkInterval",
  "TrainingCalendarNote",
  "StepperEquipmentAssignment",
  "TrainingSourceChange",
  "StepperCreateOperation",
  "TrainingSetCreateOperation",
  "BodyCompositionReferenceMeasurement",
  "CalorieDiaryOperation",
  "CalorieDiaryEntry",
  "IntakeMark",
  "CalorieAgentKey",
  "ProfileApiKey",
  "TrainingRefreshJob",
  "HealthSyncRefreshJob",
  "UnifiedPublicationBlock",
  "PhysiologyV7Lifecycle",
] as const;

export type AccountExportTable = {
  /** The name in the downloaded file. */
  name: string;
  table: string;
  /** The column that holds the profile, or the column that points at a row of `parent`. */
  column: string;
  parent?: string;
  /** Rows read at once. Less than usual where one row is large. */
  pageRows?: number;
};

const own = (name: string, table: string, column = "profileId"): AccountExportTable => ({ name, table, column });

/** What the person entered or their devices sent, and the daily result of the model. Every table here has an `id`. */
export const ACCOUNT_EXPORT: readonly AccountExportTable[] = [
  own("profile", "Profile", "id"),
  own("inBodyReports", "BodyCompositionReferenceMeasurement"),
  { ...own("days", "DailyHealthData"), pageRows: 100 },
  own("measurements", "HealthMetricSample"),
  own("heartRate", "HeartRateSample"),
  own("restingHeartRate", "RestingHeartRateSample"),
  own("sleep", "SleepSegment"),
  own("activityIntervals", "HealthActivityInterval"),
  own("workouts", "Workout"),
  own("workHours", "WorkInterval"),
  own("exercises", "ExerciseCatalog"),
  own("programs", "TrainingProgram"),
  own("programVersions", "TrainingProgramVersion"),
  own("programExercises", "ProgramExercise"),
  own("trainingSessions", "StrengthDiarySession"),
  own("trainingSessionExercises", "StrengthSessionExercise"),
  { name: "trainingSets", table: "StrengthSet", column: "sessionExerciseId", parent: "StrengthSessionExercise" },
  own("calendarNotes", "TrainingCalendarNote"),
  own("stepperEquipment", "StepperEquipmentAssignment"),
  own("calorieDiary", "CalorieDiaryEntry"),
  own("intakeMarks", "IntakeMark"),
  own("foodProducts", "food_catalog_products", "profile_id"),
  own("modelEpisodes", "ModelEpisode"),
  { name: "modelDays", table: "DailyModelState", column: "episodeId", parent: "ModelEpisode" },
];
