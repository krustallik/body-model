import { describe, expect, it, vi } from "vitest";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";
import { diaryTotals, fibreCoverage } from "@/modules/calorie-diary/calorie-diary.totals";
import { DiaryCreateSchema, DiaryPatchSchema, DiaryQuickCreateSchema, AgentQuickEntrySchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { readFibreTracking } from "@/modules/calorie-diary/fibre-tracking";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FibreSummary, fibreNote, fibreStatus } from "@/app/calorie-diary/diary-fibre";

const KEY = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = { date: "2026-12-14", mealSlot: "lunch" as const };

function transaction(options: { tracking: boolean; product?: Record<string, unknown>[]; current?: Record<string, unknown> }) {
  const tx = {
    calorieDiaryOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(undefined) },
    profile: { findUnique: vi.fn().mockResolvedValue({ fibreTracking: options.tracking }) },
    calorieDiaryEntry: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: 1, createdAt: new Date(), updatedAt: new Date() })),
      findUnique: vi.fn().mockResolvedValue(options.current ?? { source: "quick", unit: "g", portionAmount: null }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 1, date: base.date, name: "x", brand: null, barcode: null, amount: 100, unit: "g", caloriesKcalPer100: 1, proteinGPer100: 1, fatGPer100: 1, carbsGPer100: 1, mealSlot: "lunch", source: "quick", portionLabel: null, portionCount: null, ...data })),
    },
    $queryRaw: vi.fn().mockResolvedValue(options.product ?? []),
  };
  return { tx, repository: new CalorieDiaryRepository({ $transaction: (action: (t: typeof tx) => unknown) => action(tx) } as never) };
}

describe("fibre switch reader", () => {
  it("is off unless the profile switched it on, and off for a profile that cannot be read", async () => {
    const db = (row: unknown) => ({ profile: { findUnique: vi.fn().mockResolvedValue(row) } }) as never;
    expect(await readFibreTracking(db({ fibreTracking: true }), 1)).toBe(true);
    expect(await readFibreTracking(db({ fibreTracking: false }), 1)).toBe(false);
    expect(await readFibreTracking(db(null), 1)).toBe(false);
  });
});

describe("fibre in the diary contract", () => {
  it("is optional for a person and may be a stated zero or unknown", () => {
    const entry = { ...base, name: "Cafe", caloriesKcal: 500, proteinG: 20, fatG: 20, carbsG: 50 };
    expect(DiaryQuickCreateSchema.safeParse(entry).success).toBe(true);
    expect(DiaryQuickCreateSchema.parse({ ...entry, fibreG: 0 }).fibreG).toBe(0);
    expect(DiaryQuickCreateSchema.parse({ ...entry, fibreG: null }).fibreG).toBeNull();
    expect(DiaryQuickCreateSchema.safeParse({ ...entry, fibreG: -1 }).success).toBe(false);
    expect(DiaryPatchSchema.safeParse({ fibreG: 3 }).success).toBe(true);
    const manual = { ...base, name: "Soup", brand: null, barcode: null, amount: 100, unit: "g", basisAmount: 100, caloriesKcal: 50, proteinG: 2, fatG: 1, carbsG: 8 };
    expect(DiaryCreateSchema.safeParse(manual).success).toBe(true);
    expect(DiaryCreateSchema.parse({ ...manual, fibreG: 1.5 }).fibreG).toBe(1.5);
  });

  it("is optional in the agent schema only so the route can answer with an instruction", () => {
    const entry = { name: "Apple", caloriesKcal: 52, proteinG: 0.3, fatG: 0.2, carbsG: 14 };
    expect(AgentQuickEntrySchema.safeParse(entry).success).toBe(true);
    expect(AgentQuickEntrySchema.parse({ ...entry, fibreG: 2.4 }).fibreG).toBe(2.4);
    expect(AgentQuickEntrySchema.safeParse({ ...entry, fibreG: -2 }).success).toBe(false);
  });
});

describe("fibre in totals", () => {
  const entry = (fibreG: number | null) => ({ caloriesKcal: 1, proteinG: 1, fatG: 1, carbsG: 1, fibreG });
  it("sums stated values, keeps a stated zero, and is unknown when any entry is unknown", () => {
    expect(diaryTotals([entry(2), entry(0), entry(1.5)] as never).fibreG).toBe(3.5);
    expect(diaryTotals([entry(0)] as never).fibreG).toBe(0);
    expect(diaryTotals([entry(2), entry(null)] as never).fibreG).toBeNull();
    expect(diaryTotals([] as never).fibreG).toBe(0);
  });
  it("reports how much is known and how many entries are not", () => {
    expect(fibreCoverage([{ fibreG: 2 }, { fibreG: null }, { fibreG: 0 }, {}])).toEqual({ knownG: 2, unknownCount: 2 });
    expect(fibreCoverage([])).toEqual({ knownG: 0, unknownCount: 0 });
  });
});

describe("what an entry says about its fibre", () => {
  it("separates a value, 'not accounted' and 'no data'", () => {
    expect(fibreStatus(3, false)).toBe("value");
    expect(fibreStatus(0, true)).toBe("value");
    expect(fibreStatus(null, true)).toBe("untracked");
    expect(fibreStatus(undefined, true)).toBe("untracked");
    expect(fibreStatus(null, false)).toBe("unknown");
    expect(fibreStatus(Number.NaN, false)).toBe("unknown");
    expect(fibreNote("untracked", true)).toBe("Додано без обліку клітковини");
    expect(fibreNote("unknown", true)).toBe("Немає даних про клітковину");
  });
});

describe("a quick entry", () => {
  const quick = { ...base, name: "Cafe", caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70 };
  it("keeps the fibre a person typed while they track fibre, and marks it accounted for", async () => {
    const { tx, repository } = transaction({ tracking: true });
    const entry = await repository.createQuick(5, { ...quick, fibreG: 6 }, KEY(1));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fibreGPer100: 6, fibreUntracked: false }) });
    expect(entry).toMatchObject({ fibreG: 6, fibreUntracked: false });
  });
  it("stores a stated zero as zero, not as unknown", async () => {
    const { tx, repository } = transaction({ tracking: true });
    await repository.createQuick(5, { ...quick, fibreG: 0 }, KEY(2));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fibreGPer100: 0, fibreUntracked: false }) });
  });
  it("leaves an empty field unknown but accounted for: 'no data', not 'not tracked'", async () => {
    const { tx, repository } = transaction({ tracking: true });
    await repository.createQuick(5, quick, KEY(3));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fibreGPer100: null, fibreUntracked: false }) });
  });
  it("drops any fibre and marks the entry untracked while the profile does not track fibre", async () => {
    const { tx, repository } = transaction({ tracking: false });
    const entry = await repository.createQuick(5, { ...quick, fibreG: 6 }, KEY(4));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fibreGPer100: null, fibreUntracked: true }) });
    expect(entry).toMatchObject({ fibreG: null, fibreUntracked: true });
  });
  it("counts what an agent states as accounted for, whatever the owner's switch says", async () => {
    const { tx, repository } = transaction({ tracking: false });
    await repository.createQuick(5, { ...quick, fibreG: 4.2 }, KEY(5), { aiAssisted: true });
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fibreGPer100: 4.2, fibreUntracked: false, source: "ai-quick" }) });
    expect(tx.profile.findUnique).not.toHaveBeenCalled();
  });
});

describe("an entry from the catalog", () => {
  const input = { ...base, name: "Oats", brand: null, barcode: null, amount: 50, unit: "g" as const, basisAmount: 100 as const, catalogProductId: "usda-sr-legacy:1", caloriesKcal: 380, proteinG: 13, fatG: 7, carbsG: 68 };
  it("takes fibre from the catalog row, whatever the client sent", async () => {
    const { tx, repository } = transaction({ tracking: true, product: [{ sourceId: "usda-sr-legacy", unit: "g", fibreG: 10.6, fibreUntracked: false, portionLabel: null, portionAmount: null }] });
    const entry = await repository.create(5, { ...input, fibreG: 99 }, KEY(6));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ fibreGPer100: 10.6, fibreUntracked: false }) }));
    expect(entry.fibreG).toBeCloseTo(5.3);
  });
  it("keeps a product's unknown fibre unknown, and the mark of a product a user made without fibre accounting", async () => {
    const { tx, repository } = transaction({ tracking: true, product: [{ sourceId: "user", unit: "g", fibreG: null, fibreUntracked: true, portionLabel: null, portionAmount: null }] });
    await repository.create(5, input, KEY(7));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ fibreGPer100: null, fibreUntracked: true }) }));
  });
  it("stores a source product's stated zero as zero", async () => {
    const { tx, repository } = transaction({ tracking: false, product: [{ sourceId: "usda-branded", unit: "g", fibreG: 0, fibreUntracked: false, portionLabel: null, portionAmount: null }] });
    await repository.create(5, input, KEY(8));
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ fibreGPer100: 0, fibreUntracked: false }) }));
  });
});

describe("editing a quick entry's fibre", () => {
  it("sets it and marks the entry accounted for while the profile tracks fibre, and clears it to unknown", async () => {
    const tracked = transaction({ tracking: true });
    await tracked.repository.update(5, 1, { fibreG: 3 });
    expect(tracked.tx.calorieDiaryEntry.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ fibreGPer100: 3, fibreUntracked: false }) }));
    const cleared = transaction({ tracking: true });
    await cleared.repository.update(5, 1, { fibreG: null });
    expect(cleared.tx.calorieDiaryEntry.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ fibreGPer100: null, fibreUntracked: false }) }));
  });
  it("ignores fibre from a profile that does not track it", async () => {
    const { tx, repository } = transaction({ tracking: false });
    await repository.update(5, 1, { fibreG: 3, mealSlot: "dinner" });
    const data = tx.calorieDiaryEntry.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("fibreGPer100");
    expect(data).not.toHaveProperty("fibreUntracked");
    expect(data.mealSlot).toBe("dinner");
  });
  it("does not let a catalog entry's fibre be edited by hand", async () => {
    const { tx, repository } = transaction({ tracking: true, current: { source: "usda-sr-legacy", unit: "g", portionAmount: null } });
    await repository.update(5, 1, { fibreG: 3, mealSlot: "dinner" });
    expect(tx.calorieDiaryEntry.update.mock.calls[0][0].data).not.toHaveProperty("fibreGPer100");
  });
});

describe("the day's fibre line", () => {
  const render = (props: Partial<Parameters<typeof FibreSummary>[0]>) => renderToStaticMarkup(
    createElement(FibreSummary, { total: 12, known: 12, unknownCount: 0, reference: { grams: 38, ageYears: 36 }, locale: "uk", uk: true, ...props }),
  );
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  it("is a name, grams against the norm and a bar, with no sentence under it", () => {
    const html = render({});
    expect(text(html)).toBe("Клітковина 12 г / 38 г");
    expect(html).not.toMatch(/<p[ >]|<small/);
    expect(html).toContain('width:31.5');
  });
  it("marks a partial day with ≥ and keeps the reason in a tooltip only", () => {
    const html = render({ total: null, known: 6.5, unknownCount: 1 });
    expect(text(html)).toBe("Клітковина ≥ 6,5 г / 38 г");
    expect(html).toContain('title="Для 1 запису немає даних про клітковину, тому сума неповна"');
  });
  it("shows a dash while nothing about the day is known, and no bar without a norm", () => {
    expect(text(render({ total: null, known: 0, unknownCount: 2 }))).toBe("Клітковина — г / 38 г");
    const noNorm = render({ reference: null });
    expect(text(noNorm)).toBe("Клітковина 12 г");
    expect(noNorm).not.toContain("width:");
  });
});
