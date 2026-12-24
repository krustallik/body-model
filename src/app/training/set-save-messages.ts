/** What the person reads when a set request did not end plainly; the live and the edit page say the same. */
export function setSaveMessages(uk: boolean) {
  return {
    replacedElsewhere: uk
      ? "Інша вкладка вже замінила цю чернетку. Перевірте поточну операцію перед продовженням."
      : "Another tab already replaced this draft. Check the current operation before continuing.",
    changedElsewhere: uk
      ? "Інша вкладка вже змінила чернетку. Перевірте поточну операцію перед продовженням."
      : "Another tab already changed this draft. Check the current operation before continuing.",
    resistanceChanged: uk
      ? "Опір вправи змінився до збереження. Сесію оновлено; чернетку збережено. Натисніть «Створити знову», щоб повторити як новий запит."
      : "The exercise resistance changed before the set was saved. The session was refreshed and the draft kept. Choose “Create again” to submit a new intent.",
    conflict: uk
      ? "Операція конфліктує з поточним станом підходу. Чернетку збережено; результат не позначено як успішний."
      : "The operation conflicts with the current set state. Your draft is saved and was not marked successful.",
    notStored: uk
      ? "Запит не було збережено. Чернетку залишено; натисніть «Створити знову», якщо хочете новий запит."
      : "The request was not saved. Your draft is kept; choose “Create again” if you want a new request.",
    deletedLater: uk
      ? "Цей підхід був збережений і потім видалений. Чернетку залишено; натисніть «Створити знову», якщо хочете новий запис."
      : "This set was saved and later deleted. Your draft is kept; choose “Create again” to make a new record.",
    draftNotUpdated: uk
      ? "Не вдалося надійно оновити чернетку. Вона залишилася збереженою; новий запит не надіслано."
      : "Could not safely update the saved draft. It remains stored; no new request was sent.",
  };
}
