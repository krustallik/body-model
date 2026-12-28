import type { Locale } from "@/i18n/i18n-provider";

type PrivacySection = { title: string; text: string };

/**
 * What happens to personal data, in plain words. It must stay true: change it together with the thing it describes
 * (a new recipient, another hosting company, how long copies are kept in `docs/operations/backups.md`).
 */
export function privacyNotice(locale: Locale, contactEmail: string | null): { title: string; sections: PrivacySection[] } {
  return locale === "uk" ? {
    title: "Що відбувається з вашими даними",
    sections: [
      { title: "Що зберігається", text: "Email, ім’я, дані профілю й усе, що ви внесли або надіслав телефон: вага, склад тіла, харчування, тренування, кроки, сон, пульс. Пароль зберігається лише у вигляді хешу. Поки ви ввійшли на сайт, записані також IP-адреса й назва браузера." },
      { title: "Навіщо", text: "Щоб показувати вам графіки й рахувати прогнози. Дані не продаються, реклами й сторонньої аналітики на сайті немає." },
      { title: "Де", text: "На орендованому сервері німецької компанії Contabo. Доступ до сервера має адміністратор сервісу. Зашифровані резервні копії можуть бути також у GitHub і на комп’ютері адміністратора." },
      { title: "Хто ще їх отримує", text: "Сервіс листів Brevo отримує ваш email і текст листів: коди та повідомлення про вхід, новий пароль і нові ключі. Тренер або ШІ-застосунок бачать ваші дані лише тоді, коли ви самі їх підключили, і до того часу, поки не відключите." },
      { title: "Як довго", text: "Поки існує акаунт. Після видалення акаунта дані зникають із сайту одразу, а з резервних копій протягом 90 днів. Продукти, які ви додали до спільного каталогу, лишаються там без зв’язку з вами." },
      { title: "Ваші права", text: `Ви можете будь-коли завантажити, виправити або видалити свої дані й відкликати згоду. ${contactEmail ? `Питання пишіть на ${contactEmail}.` : "З питаннями звертайтеся до адміністратора сервісу."} Також можна поскаржитися до органу із захисту даних у вашій країні.` },
    ],
  } : {
    title: "What happens to your data",
    sections: [
      { title: "What is stored", text: "Your email, name, profile details and everything you entered or your phone sent: weight, body composition, nutrition, training, steps, sleep, heart rate. The password is stored only as a hash. While you are signed in, the IP address and the name of the browser are stored too." },
      { title: "Why", text: "To show you charts and calculate forecasts. The data is not sold, and the site has no advertising and no third-party analytics." },
      { title: "Where", text: "On a server rented from the German company Contabo. The service administrator has access to the server. Encrypted backups may also be kept in GitHub and on the administrator’s computer." },
      { title: "Who else receives it", text: "The mail service Brevo receives your email address and the text of the letters: codes and notices about a sign-in, a new password and new keys. A trainer or an AI app sees your data only if you connected it yourself, and only until you disconnect it." },
      { title: "How long", text: "While the account exists. After you delete the account the data disappears from the site at once and from the backups within 90 days. Products you added to the shared catalogue stay there without a link to you." },
      { title: "Your rights", text: `You can download, correct or delete your data and withdraw your consent at any time. ${contactEmail ? `Send questions to ${contactEmail}.` : "Ask the service administrator if you have questions."} You can also complain to the data protection authority of your country.` },
    ],
  };
}
