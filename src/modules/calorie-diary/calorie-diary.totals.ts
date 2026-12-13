import type { DiaryEntryDto, DiaryTotals } from "./calorie-diary.schema";

export const nutrients = ["caloriesKcal", "proteinG", "fatG", "carbsG"] as const;

// A total is unknown when any entry in the group is unknown. It is never reported as zero.
export function diaryTotals(entries: DiaryEntryDto[]): DiaryTotals {
  return Object.fromEntries(nutrients.map((key) => [key,
    entries.some((entry) => entry[key] === null) ? null : entries.reduce((sum, entry) => sum + (entry[key] ?? 0), 0),
  ])) as DiaryTotals;
}
