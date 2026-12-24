import { z } from "zod";

/**
 * Consent shown before a new account is created. A shipped version is frozen: a changed text is a new version, and the
 * accepted version and its time are stored in `UserConsent`. Version 1 was shown until 2026-12 and was not stored.
 * The text is written for this app's own use; it is not a reviewed legal document.
 */
export const REGISTRATION_CONSENT_VERSION = "registration-consent-v2" as const;

export const REGISTRATION_CONSENT_TEXT = {
  uk: {
    title: "Згода на обробку даних",
    paragraphs: [
      "BodyCast зберігатиме ваш email, ім’я і дані, які ви вносите: вагу, заміри й склад тіла, щоденник харчування, тренування, а також дані синхронізації зі здоров’ям, якщо ви її вмикаєте. Частина з них є даними про здоров’я.",
      "Дані потрібні, щоб показувати ваші графіки, а також рахувати прогнози й моделі. Сервіс не є медичним: він не ставить діагнозів, не лікує і не замінює консультацію лікаря.",
      "Сервіс безкоштовний. Синхронізацію й окремі модулі можна вимкнути будь-коли в налаштуваннях.",
      "Завантажити всі свої дані або видалити акаунт можна будь-коли самостійно: Профіль → Акаунт. Якщо вам менше 18 років, реєструйтеся з дозволу батьків або опікунів.",
    ],
    checkbox: "Я прочитав(ла) і погоджуюся з цією згодою.",
  },
  en: {
    title: "Consent to data processing",
    paragraphs: [
      "BodyCast will store your email, name and the data you enter: weight, measurements and body composition, the food diary, training, and health-sync data if you turn sync on. Some of it is health data.",
      "The data is used to show your charts and to calculate forecasts and models. The service is not medical: it does not diagnose or treat and does not replace a doctor.",
      "The service is free. You can turn sync and individual modules off at any time in settings.",
      "You can download all your data or delete the account yourself at any time: Profile → Account. If you are under 18, register with the permission of a parent or guardian.",
    ],
    checkbox: "I have read and agree to this consent.",
  },
} as const;

/** The request must carry the consent version and an explicit acceptance. */
export const RegistrationConsentSchema = z.object({
  consentAccepted: z.literal(true),
  consentVersion: z.literal(REGISTRATION_CONSENT_VERSION),
});
