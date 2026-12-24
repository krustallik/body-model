/** Apple Health names of workouts in Ukrainian; the stored value stays as the phone sent it. */
const WORKOUT_TYPE_UK: Readonly<Record<string, string>> = {
  "High Intensity Interval Training": "Інтервальне тренування",
  "Traditional Strength Training": "Силове тренування",
  "Functional Strength Training": "Функціональне силове тренування",
  "Mixed Cardio": "Змішане кардіо",
  "Stair Climbing": "Степер",
  Elliptical: "Еліпс",
  Swimming: "Плавання",
  Cycling: "Велосипед",
  Walking: "Ходьба",
  Running: "Біг",
  Hiking: "Похід",
  Rowing: "Веслування",
  Yoga: "Йога",
};

export function workoutTypeLabel(type: string, uk: boolean): string {
  const name = type.trim();
  return (uk ? WORKOUT_TYPE_UK[name] : undefined) ?? name;
}
