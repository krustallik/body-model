import type { DiaryEntryDto, DiaryTotals } from "./calorie-diary.schema";

export const nutrients = ["caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG"] as const;

// A total is unknown when any entry in the group is unknown. It is never reported as zero.
export function diaryTotals(entries: DiaryEntryDto[]): DiaryTotals {
  return Object.fromEntries(nutrients.map((key) => [key,
    entries.some((entry) => entry[key] === null) ? null : entries.reduce((sum, entry) => sum + (entry[key] ?? 0), 0),
  ])) as DiaryTotals;
}

/**
 * What is known about a group's fibre: the sum of the entries that state it, and how many do not. The total above stays
 * unknown when any entry is unknown; this is only for showing "12 g, 2 entries without data" next to it.
 */
export function fibreCoverage(entries: Array<{ fibreG?: number | null }>): { knownG: number; unknownCount: number } {
  let knownG = 0;
  let unknownCount = 0;
  for (const entry of entries) {
    if (entry.fibreG === null || entry.fibreG === undefined) unknownCount += 1;
    else knownG += entry.fibreG;
  }
  return { knownG, unknownCount };
}
