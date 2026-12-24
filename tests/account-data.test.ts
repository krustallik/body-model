import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { ACCOUNT_DELETE_ORDER, ACCOUNT_EXPORT } from "@/modules/account/account-tables";

type Field = (typeof Prisma.dmmf.datamodel.models)[number]["fields"][number] & { relationFromFields?: readonly string[]; relationOnDelete?: string };
const models = Prisma.dmmf.datamodel.models.map(({ name, fields }) => ({ name, fields: fields as readonly Field[] }));
const position = new Map<string, number>(ACCOUNT_DELETE_ORDER.map((table, index) => [table, index]));
const references = (fields: readonly Field[]) => fields.filter((field) => (field.relationFromFields?.length ?? 0) > 0);

/** Tables that keep their rows on purpose: the shared catalogue only forgets who added them. */
const SHARED = new Set(["food_catalog_products", "food_catalog_corrections"]);
/** Tables of the person that are not in the download, with the reason. */
const NOT_EXPORTED: Record<string, string> = {
  UserConsent: "in the head of the file",
  Session: "sign-in data", Account: "password hash", ProfileApiKey: "secret hash", CalorieAgentKey: "secret hash",
  TrainerInvite: "secret hash", TrainerLink: "names another person",
  HealthSyncSnapshot: "a raw packet; its values are in the tables above", HealthSyncAudit: "a raw packet; its values are in the tables above",
  CalorieDiaryOperation: "protection from a double write", StepperCreateOperation: "protection from a double write", TrainingSetCreateOperation: "protection from a double write",
  HealthSyncRefreshJob: "queue", TrainingRefreshJob: "queue", TrainingSourceChange: "queue", UnifiedPublicationBlock: "queue", ActivationRollbackEntry: "queue", PhysiologyV7Lifecycle: "queue",
  ExerciseLoadConfiguration: "settings derived from the exercise", food_catalog_corrections: "belongs to the shared catalogue",
};
const DERIVED = /Shadow|^Unified|^PhysiologyV7|^ActiveEnergy|^StepperReconciliation|^ModelRecoveryRun$|^ModelUnknownInterval$|^StrengthSessionAccounting|^StrengthDiaryProgramChange$/;

/** The models that hold a person's rows: they point at the profile or the user, directly or through a parent. */
function personalModels(): Set<string> {
  const personal = new Set(["Profile"]);
  for (let size = -1; size !== personal.size;) {
    size = personal.size;
    for (const { name, fields } of models) {
      if (references(fields).some(({ type }) => type === "User" || (personal.has(type) && !SHARED.has(type)))) personal.add(name);
    }
  }
  return personal;
}

describe("account data tables", () => {
  it("deletes every table that points at a person, itself or together with its parent", () => {
    const covered = new Set<string>([...ACCOUNT_DELETE_ORDER, "Profile", "User"]);
    for (let size = -1; size !== covered.size;) {
      size = covered.size;
      for (const { name, fields } of models) {
        if (references(fields).some((field) => field.isRequired && field.relationOnDelete === "Cascade" && covered.has(field.type))) covered.add(name);
      }
    }
    expect([...personalModels()].filter((name) => !covered.has(name) && !SHARED.has(name))).toEqual([]);
  });

  it("empties a table before the table it points at", () => {
    const wrong = models.flatMap(({ name, fields }) => references(fields)
      .filter(({ type, relationOnDelete }) => type !== name && position.has(type) && relationOnDelete !== "Cascade" && relationOnDelete !== "SetNull")
      .filter(({ type }) => position.has(name) && position.get(name)! > position.get(type)!)
      .map(({ type }) => `${name} -> ${type}`));
    expect(wrong).toEqual([]);
    expect(ACCOUNT_DELETE_ORDER.at(-1)).toBe("PhysiologyV7Lifecycle");
  });

  it("puts every personal table in the download or says why not", () => {
    const exported = new Set(ACCOUNT_EXPORT.map(({ table }) => table));
    expect([...personalModels()].filter((name) => !exported.has(name) && !DERIVED.test(name) && !(name in NOT_EXPORTED))).toEqual([]);
    expect(new Set(ACCOUNT_EXPORT.map(({ name }) => name)).size).toBe(ACCOUNT_EXPORT.length);
  });

  it("names only columns that exist", () => {
    const columns = (name: string) => models.find((model) => model.name === name)?.fields.map((field) => field.name) ?? [];
    for (const { table, column, parent } of ACCOUNT_EXPORT) {
      expect(columns(table), table).toEqual(expect.arrayContaining(["id", column]));
      if (parent) expect(columns(parent)).toContain("profileId");
    }
    for (const table of ACCOUNT_DELETE_ORDER) expect(columns(table), table).toContain("profileId");
  });
});
