"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n/i18n-provider";
import { publishTrainerMode } from "@/components/use-health-sync-preferences";
import { TRAINER_CONSENT_TEXT, TRAINER_CONSENT_VERSION, type MyTrainerDto } from "@/modules/trainer/trainer.contract";
import card from "./profile-calorie-source.module.css";
import styles from "./profile-trainer.module.css";

const ENDPOINT = "/api/v1/profile/trainer";
type TrainerState = { trainerMode: boolean; trainer: MyTrainerDto | null };

function errorText(code: string | undefined, uk: boolean): string {
  switch (code) {
    case "invalid_code": return uk ? "Код не підходить. Можливо, його вже використали або минуло 7 днів. Попросіть у тренера новий." : "This code does not work. It may be used or older than 7 days. Ask the trainer for a new one.";
    case "own_code": return uk ? "Це ваш власний код. Його має ввести підопічний." : "This is your own code. A trainee has to enter it.";
    case "already_connected": return uk ? "У вас уже є тренер. Спочатку відключіть його." : "You already have a trainer. Disconnect them first.";
    case "rate_limited": return uk ? "Забагато спроб. Спробуйте за 10 хвилин." : "Too many attempts. Try again in 10 minutes.";
    default: return uk ? "Не вдалося виконати запит. Спробуйте ще раз." : "The request failed. Please try again.";
  }
}

/** Sends a request and returns its body; a refusal becomes an error with a text for the person. */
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

/** Both sides of the trainer feature in the profile: the person's own trainer, and the person as a trainer. */
export function ProfileTrainer({ locale }: { locale: Locale }) {
  const uk = locale === "uk";
  const consent = TRAINER_CONSENT_TEXT[locale];
  const [state, setState] = useState<TrainerState | null>(null);
  const [code, setCode] = useState("");
  const [found, setFound] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ part: "trainee" | "trainer"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    send<TrainerState>(uk, ENDPOINT, "GET")
      .then((body) => { if (active) setState(body); })
      .catch((caught: unknown) => { if (active) setError({ part: "trainee", text: caught instanceof Error ? caught.message : errorText(undefined, uk) }); });
    return () => { active = false; };
  }, [uk]);

  async function run(part: "trainee" | "trainer", action: () => Promise<void>) {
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

  function checkCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run("trainee", async () => {
      setAgreed(false);
      setFound((await send<{ trainerName: string }>(uk, `${ENDPOINT}/preview`, "POST", { code })).trainerName);
    });
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run("trainee", async () => {
      const body = await send<{ trainer: MyTrainerDto | null }>(uk, ENDPOINT, "POST", { code, consentAccepted: agreed, consentVersion: TRAINER_CONSENT_VERSION });
      setState((current) => current && { ...current, trainer: body.trainer });
      cancelCode();
    });
  }

  function cancelCode() {
    setFound(null);
    setAgreed(false);
    setCode("");
  }

  function disconnect(trainerName: string) {
    if (!window.confirm(uk ? `Відключити тренера «${trainerName}»? Доступ до ваших тренувань і харчування зникне одразу.` : `Disconnect the trainer “${trainerName}”? They lose access to your training and nutrition at once.`)) return;
    void run("trainee", async () => {
      await send(uk, ENDPOINT, "DELETE");
      setState((current) => current && { ...current, trainer: null });
    });
  }

  function toggleTrainerMode(trainerMode: boolean) {
    void run("trainer", async () => {
      await send(uk, ENDPOINT, "PATCH", { trainerMode });
      setState((current) => current && { ...current, trainerMode });
      publishTrainerMode(trainerMode);
    });
  }

  const shares = (
    <>
      <ul className={styles.shares}>{consent.shares.map((item) => <li key={item}>{item}</li>)}</ul>
      <p className={card.note}>{consent.hidden}</p>
    </>
  );
  const date = (iso: string) => new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", { dateStyle: "long" }).format(new Date(iso));

  return (
    <>
      <section className={card.card} aria-labelledby="my-trainer-title" aria-busy={state === null || busy}>
        <p className={card.eyebrow}>{uk ? "Для підопічного" : "As a trainee"}</p>
        <h2 id="my-trainer-title">{uk ? "Мій тренер" : "My trainer"}</h2>
        {state === null && !error && <p role="status">{uk ? "Завантаження…" : "Loading…"}</p>}

        {state?.trainer && (
          <>
            <p className={styles.person}><strong>{state.trainer.trainerName}</strong><span>{uk ? `з ${date(state.trainer.connectedAt)}` : `since ${date(state.trainer.connectedAt)}`}</span></p>
            <p className={card.note}>{uk ? "Тренер бачить:" : "The trainer sees:"}</p>
            {shares}
            <button type="button" className={styles.danger} disabled={busy} onClick={() => disconnect(state.trainer!.trainerName)}>{uk ? "Відключити тренера" : "Disconnect trainer"}</button>
          </>
        )}

        {state && !state.trainer && found === null && (
          <form className={styles.codeForm} onSubmit={checkCode}>
            <p className={card.note}>{uk ? "Якщо у вас є тренер, введіть код, який він дав. Спершу ви побачите, що саме відкриється." : "If you have a trainer, enter the code they gave you. You will first see what opens."}</p>
            <label htmlFor="trainer-code">{uk ? "Код від тренера" : "Code from the trainer"}</label>
            <div className={styles.row}>
              <input id="trainer-code" value={code} onChange={(event) => setCode(event.target.value)} placeholder="ABCDE-FGHJK" maxLength={24} autoComplete="off" autoCapitalize="characters" spellCheck={false} required />
              <button type="submit" className={styles.primary} disabled={busy || code.trim() === ""}>{uk ? "Перевірити код" : "Check code"}</button>
            </div>
          </form>
        )}

        {state && !state.trainer && found !== null && (
          <form className={styles.codeForm} onSubmit={connect}>
            <p className={styles.person}><strong>{found}</strong><span>{uk ? "хоче бути вашим тренером" : "wants to be your trainer"}</span></p>
            <p className={card.note}>{uk ? "Якщо погодитеся, тренер бачитиме:" : "If you agree, the trainer will see:"}</p>
            {shares}
            <label className={styles.agree}>
              <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
              {consent.checkbox}
            </label>
            <div className={styles.row}>
              <button type="submit" className={styles.primary} disabled={busy || !agreed}>{uk ? "Підключити тренера" : "Connect trainer"}</button>
              <button type="button" className={styles.secondary} disabled={busy} onClick={cancelCode}>{uk ? "Не зараз" : "Not now"}</button>
            </div>
          </form>
        )}
        {error?.part === "trainee" && <p className={card.error} role="alert">{error.text}</p>}
      </section>

      <section className={card.card} aria-labelledby="trainer-mode-title">
        <p className={card.eyebrow}>{uk ? "Для тренера" : "As a trainer"}</p>
        <h2 id="trainer-mode-title">{uk ? "Я тренер" : "I am a trainer"}</h2>
        <p className={card.note}>{uk
          ? "Додає в меню розділ «Підопічні». Там ви створюєте код для підопічного й бачите тренування та харчування тих, хто погодився. Якщо вимкнути, розділ закриється, а підключення збережуться."
          : "Adds “Trainees” to the menu. There you create a code for a trainee and see the training and nutrition of those who agreed. When off, the section closes and the connections are kept."}</p>
        <fieldset className={card.options} disabled={state === null || busy}>
          <legend>{uk ? "Режим тренера" : "Trainer mode"}</legend>
          <label>
            <input type="checkbox" name="trainerMode" checked={state?.trainerMode === true} onChange={(event) => toggleTrainerMode(event.target.checked)} />
            {uk ? "Я тренер" : "I am a trainer"}
          </label>
        </fieldset>
        {state?.trainerMode && <Link className={styles.secondary} href="/trainer">{uk ? "Відкрити «Підопічні»" : "Open Trainees"}</Link>}
        {error?.part === "trainer" && <p className={card.error} role="alert">{error.text}</p>}
      </section>
    </>
  );
}
