"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PrivacyNotice } from "@/components/privacy-notice";
import folded from "@/components/privacy-notice.module.css";
import type { Locale } from "@/i18n/i18n-provider";
import type { AccountConsentDto } from "@/modules/account/account.service";
import { REGISTRATION_CONSENT_TEXT, REGISTRATION_CONSENT_VERSION } from "@/modules/auth/registration-consent";
import card from "./profile-calorie-source.module.css";
import styles from "./profile-account-data.module.css";

const ENDPOINT = "/api/v1/account";

function errorText(code: string | undefined, uk: boolean): string {
  switch (code) {
    case "invalid_password": return uk ? "Пароль не підходить. Акаунт не видалено." : "The password is wrong. The account was not deleted.";
    case "service_owner": return uk ? "Це акаунт власника сервісу. Без нього сайт не працюватиме, тому тут його не видалити." : "This is the service owner's account. The site cannot work without it, so it cannot be deleted here.";
    case "rate_limited": return uk ? "Забагато спроб. Спробуйте за 15 хвилин." : "Too many attempts. Try again in 15 minutes.";
    default: return uk ? "Не вдалося виконати запит. Спробуйте ще раз." : "The request failed. Please try again.";
  }
}

async function send<T>(uk: boolean, path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(errorText(failure.error, uk));
  }
  return response.json() as Promise<T>;
}

/** The person's rights over their data: the consent they gave, a copy of everything, and deleting the account. */
export function ProfileAccountData({ locale, contactEmail }: { locale: Locale; contactEmail: string | null }) {
  const uk = locale === "uk";
  const consentText = REGISTRATION_CONSENT_TEXT[locale];
  const [consent, setConsent] = useState<AccountConsentDto | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ part: "consent" | "delete"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    send<{ consent: AccountConsentDto }>(uk, ENDPOINT, "GET")
      .then((body) => { if (active) setConsent(body.consent); })
      .catch((caught: unknown) => { if (active) setError({ part: "consent", text: caught instanceof Error ? caught.message : errorText(undefined, uk) }); });
    return () => { active = false; };
  }, [uk]);

  async function run(part: "consent" | "delete", action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError({ part, text: caught instanceof Error ? caught.message : errorText(undefined, uk) });
    } finally {
      setBusy(false);
    }
  }

  function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!window.confirm(uk
      ? "Видалити акаунт і всі ваші дані: вагу, харчування, тренування, дані з телефона й прогнози? Повернути їх буде неможливо."
      : "Delete the account and all your data: weight, nutrition, training, phone data and forecasts? This cannot be undone.")) return;
    void run("delete", async () => {
      await send(uk, ENDPOINT, "DELETE", { password });
      // A full load, so nothing of the deleted account stays in the memory of the page.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    });
  }

  return (
    <>
      <section className={card.card} aria-labelledby="my-data-title">
        <p className={card.eyebrow}>{uk ? "Приватність" : "Privacy"}</p>
        <h2 id="my-data-title">{uk ? "Мої дані" : "My data"}</h2>
        <PrivacyNotice contactEmail={contactEmail} />
        <details className={folded.notice}>
          <summary>{consentText.title}</summary>
          {consentText.paragraphs.map((paragraph) => <p key={paragraph} className={card.note}>{paragraph}</p>)}
        </details>
        {consent?.acceptedAt && (
          <p className={card.note}>{uk ? "Згоду надано: " : "Consent given: "}{new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", { dateStyle: "long" }).format(new Date(consent.acceptedAt))}</p>
        )}
        {consent && !consent.acceptedAt && (
          <div className={styles.missing}>
            <p>{uk ? "Згоди з цим текстом ще не записано. Прочитайте його й підтвердьте." : "Your consent to this text is not recorded yet. Please read it and confirm."}</p>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => void run("consent", async () => {
              setConsent((await send<{ consent: AccountConsentDto }>(uk, `${ENDPOINT}/consent`, "POST", { consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION })).consent);
            })}>{uk ? "Погоджуюся" : "I agree"}</button>
          </div>
        )}
        {error?.part === "consent" && <p className={card.error} role="alert">{error.text}</p>}
        <p className={card.note}>{uk ? "Усі ваші записи одним файлом JSON: день за днем, з вагою, харчуванням, тренуваннями й даними з телефона." : "All your records in one JSON file: day by day, with weight, nutrition, training and phone data."}</p>
        <a className={styles.secondary} href={`${ENDPOINT}/export`} download>{uk ? "Завантажити мої дані" : "Download my data"}</a>
      </section>

      <section className={card.card} aria-labelledby="delete-account-title">
        <h2 id="delete-account-title">{uk ? "Видалити акаунт" : "Delete account"}</h2>
        <p className={card.note}>{uk
          ? "Видаляє акаунт і всі ваші дані з сайту одразу й назавжди. Якщо записи ще знадобляться, спершу завантажте їх."
          : "Removes the account and all your data from the site at once and for good. Download your records first if you may need them."}</p>
        <form className={styles.deleteForm} onSubmit={deleteAccount}>
          <label htmlFor="delete-account-password">{uk ? "Ваш пароль" : "Your password"}</label>
          <div className={styles.row}>
            <input id="delete-account-password" type="password" autoComplete="current-password" maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} />
            <button type="submit" className={styles.danger} disabled={busy || password === ""}>{busy && password !== "" ? (uk ? "Видаляємо…" : "Deleting…") : (uk ? "Видалити назавжди" : "Delete for good")}</button>
          </div>
        </form>
        {error?.part === "delete" && <p className={card.error} role="alert">{error.text}</p>}
      </section>
    </>
  );
}
