/**
 * What a first, formula-based model still needs, in plain words. Shared by
 * Diagnostics, Forecast and Goal so they all say the same thing.
 */
export function describeMissingForFirstModel(
  noModel: { missingProfileFields: readonly string[]; weighInCount: number },
  uk: boolean,
): { problems: string[]; fixes: string[]; note: string } {
  const problems: string[] = [];
  const fixes: string[] = [];
  const missingProfile = noModel.missingProfileFields.map((field) => PROFILE_FIELD_LABELS[field]?.[uk ? 0 : 1] ?? field);
  if (missingProfile.length > 0) {
    problems.push(uk ? `У профілі бракує: ${missingProfile.join(", ")}.` : `The profile is missing: ${missingProfile.join(", ")}.`);
  }
  if (noModel.weighInCount === 0) {
    problems.push(uk ? "Немає жодного зважування." : "There is no weigh-in yet.");
  }
  if (problems.length === 0) {
    problems.push(uk ? "Модель ще не створена." : "The model has not been created yet.");
    fixes.push(uk ? "Натисніть «Запустити модель»." : "Press “Start model”.");
  } else {
    fixes.push(uk
      ? "Заповніть профіль і додайте хоча б одне зважування, потім натисніть «Запустити модель»."
      : "Complete the profile and add at least one weigh-in, then press “Start model”.");
  }
  return {
    problems, fixes,
    note: uk
      ? "Історії для підлаштування не потрібно: достатньо профілю (стать, дата народження, зріст) і одного зважування. Тоді модель рахує за загальними формулами — з типовою часткою жиру й типовим харчуванням — і лишається попередньою, поки не з’явиться історія."
      : "No history is needed for tuning: the profile (sex, birth date, height) and one weigh-in are enough. The model then uses general formulas — a typical fat share and typical nutrition — and stays preliminary until history builds up.",
  };
}

const PROFILE_FIELD_LABELS: Record<string, readonly [string, string]> = {
  sex: ["стать", "sex"],
  dateOfBirth: ["дата народження", "date of birth"],
  heightCm: ["зріст", "height"],
};
