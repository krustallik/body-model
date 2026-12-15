import { z } from "zod";

/**
 * Consent shown before a new account is created. Version 1 is frozen: a changed
 * text is a new version, and the version and time of the accepted text are stored
 * on the user. The text is written for this app's own use; it is not a reviewed
 * legal document.
 */
export const REGISTRATION_CONSENT_VERSION = "registration-consent-v1" as const;

export const REGISTRATION_CONSENT_TEXT = {
  uk: {
    title: "Згода на обробку даних",
    paragraphs: [
      "BodyCast зберігатиме ваш email, ім’я і дані, які ви вносите: вагу, заміри й склад тіла, щоденник харчування, тренування, а також дані синхронізації зі здоров’ям, якщо ви її вмикаєте.",
      "Дані потрібні, щоб показувати ваші графіки, а також рахувати прогнози й моделі. Сервіс не є медичним: він не ставить діагнозів, не лікує і не замінює консультацію лікаря.",
      "Сервіс безкоштовний. Ви можете в будь-який час вимкнути синхронізацію й окремі модулі в налаштуваннях.",
      "Щоб видалити свої дані, звернітеся до адміністратора сервісу. Якщо вам менше 18 років, реєструйтеся з дозволу батьків або опікунів.",
    ],
    checkbox: "Я прочитав(ла) і погоджуюся з цією згодою.",
  },
  en: {
    title: "Consent to data processing",
    paragraphs: [
      "BodyCast will store your email, name and the data you enter: weight, measurements and body composition, the food diary, training, and health-sync data if you turn sync on.",
      "The data is used to show your charts and to calculate forecasts and models. The service is not medical: it does not diagnose or treat and does not replace a doctor.",
      "The service is free. You can turn sync and individual modules off at any time in settings.",
      "To have your data deleted, contact the service administrator. If you are under 18, register with the permission of a parent or guardian.",
    ],
    checkbox: "I have read and agree to this consent.",
  },
} as const;

/** The request must carry the consent version and an explicit acceptance. */
export const RegistrationConsentSchema = z.object({
  consentAccepted: z.literal(true),
  consentVersion: z.literal(REGISTRATION_CONSENT_VERSION),
});
