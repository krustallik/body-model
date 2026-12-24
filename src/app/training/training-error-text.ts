/** What a refusal of the training API means for the person, by its stable code. */
const TRAINING_ERROR_TEXT: Record<string, readonly [uk: string, en: string]> = {
  unauthorized: ["Вхід застарів. Увійдіть ще раз.", "Your sign-in expired. Sign in again."],
  active_session_exists: ["Уже триває інше тренування. Завершіть або скасуйте його.", "Another workout is in progress. Finish or cancel it first."],
  program_not_found: ["Такої програми вже немає.", "This program no longer exists."],
  program_changed: ["Програму тим часом змінили в іншому вікні. Відкрийте її ще раз.", "The program was changed in another window. Open it again."],
  program_archived: ["Програма в архіві. Поверніть її з архіву, щоб користуватися.", "The program is archived. Restore it to use it."],
  program_version_not_found: ["Такої версії програми вже немає.", "This program version no longer exists."],
  session_not_found: ["Такого тренування вже немає.", "This workout no longer exists."],
  completed_session_not_found: ["Такого завершеного тренування немає.", "There is no such finished workout."],
  session_not_active: ["Це тренування вже завершене.", "This workout is already finished."],
  session_not_editable: ["Це тренування не можна редагувати.", "This workout cannot be edited."],
  session_exercise_not_found: ["Цієї вправи вже немає в тренуванні.", "This exercise is no longer in the workout."],
  set_not_found: ["Цей підхід уже видалено.", "This set was already deleted."],
  set_validation_error: ["Перевірте дані підходу: вагу, повторення й опір.", "Check the set: weight, reps, and resistance."],
  set_create_operation_conflict: ["Цей запис уже збережено з іншими числами. Оновіть сторінку.", "This entry was already saved with other numbers. Reload the page."],
  set_create_operation_tombstoned: ["Цей підхід уже видалено.", "This set was already deleted."],
  set_create_operation_unresolved: ["Збереження ще не підтверджене. Спробуйте за хвилину.", "The save is not confirmed yet. Try again in a minute."],
  workout_already_matched: ["Це тренування з годинника вже з’єднане з іншим записом.", "This watch workout is already linked to another entry."],
  workout_not_found: ["Такого тренування з годинника немає.", "There is no such watch workout."],
  workout_not_eligible: ["Це тренування з годинника не підходить для запису.", "This watch workout cannot be used for an entry."],
  catalog_not_found: ["Такої вправи немає в каталозі.", "There is no such exercise in the catalog."],
  snapshot_immutable: ["Збережену вправу не можна змінити.", "A saved exercise cannot be changed."],
  exercise_has_sets: ["У вправі є записані підходи. Спочатку видаліть їх.", "The exercise has logged sets. Delete them first."],
  resistance_change_blocked: ["У вправі є записані підходи, тому тип опору не змінити.", "The exercise has logged sets, so its resistance type cannot change."],
  training_concurrent_mutation: ["Дані змінилися під час збереження. Спробуйте ще раз.", "The data changed while saving. Try again."],
  strength_energy_source_stale: ["Дані змінилися під час збереження. Спробуйте ще раз.", "The data changed while saving. Try again."],
  idempotency_key_payload_mismatch: ["Цей запис уже збережено з іншими числами. Оновіть сторінку.", "This entry was already saved with other numbers. Reload the page."],
  operation_tombstoned: ["Цей запис уже видалено.", "This entry was already deleted."],
  set_create_operation_rejected: ["Сервер не прийняв підхід. Перевірте числа.", "The server did not accept the set. Check the numbers."],
  not_found: ["Запису не знайдено.", "The entry was not found."],
  not_found_or_read_only: ["Цей запис не можна змінити.", "This entry cannot be changed."],
  invalid_request: ["Перевірте введені дані.", "Check the values you entered."],
  invalid_period: ["Перевірте дати періоду.", "Check the dates of the period."],
  payload_too_large: ["Забагато даних в одному запиті.", "Too much data in one request."],
  rate_limited: ["Забагато запитів. Спробуйте за хвилину.", "Too many requests. Try again in a minute."],
  internal_error: ["Помилка на сервері. Спробуйте ще раз.", "The server failed. Try again."],
};

export function trainingErrorText(code: string | undefined, uk: boolean): string | null {
  const text = code === undefined ? undefined : TRAINING_ERROR_TEXT[code];
  return text === undefined ? null : text[uk ? 0 : 1];
}
