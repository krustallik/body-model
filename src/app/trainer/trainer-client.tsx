"use client";

import { useState } from "react";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { TRAINER_INVITE_DAYS, TRAINER_SUMMARY_DAYS, type CreatedTrainerInviteDto, type TraineeSummaryDto, type TrainerInviteDto } from "@/modules/trainer/trainer.contract";
import { dayText, numberText, relativeDay, workoutsWord } from "./trainer-format";
import { useTrainerRead } from "./use-trainer-read";
import styles from "./trainer.module.css";

const INVITES = "/api/v1/trainer/invites";

/** The trainer's own page: codes for new trainees, and a card per trainee. */
export function TrainerClient() {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const trainees = useTrainerRead<{ trainees: TraineeSummaryDto[] }>("/api/v1/trainer/trainees");
  const invites = useTrainerRead<{ invites: TrainerInviteDto[] }>(INVITES);
  const [created, setCreated] = useState<CreatedTrainerInviteDto | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notTrainer = trainees.error === "not_a_trainer";
  const waiting = invites.data?.invites.filter((invite) => invite.id !== created?.id) ?? [];

  async function change(path: string, method: "POST" | "DELETE"): Promise<{ invite?: CreatedTrainerInviteDto } | null> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(path, { method, cache: "no-store" });
      const body = await response.json() as { invite?: CreatedTrainerInviteDto; error?: string };
      if (response.ok) return body;
      setError(body.error === "too_many_invites"
        ? (uk ? "Забагато невикористаних кодів. Скасуйте зайві." : "Too many unused codes. Cancel some first.")
        : (uk ? "Не вдалося виконати запит. Спробуйте ще раз." : "The request failed. Please try again."));
    } catch {
      setError(uk ? "Не вдалося виконати запит. Спробуйте ще раз." : "The request failed. Please try again.");
    } finally {
      setBusy(false);
    }
    return null;
  }

  async function createInvite() {
    const body = await change(INVITES, "POST");
    if (!body?.invite) return;
    setCreated(body.invite);
    setCopied(false);
    invites.reload();
  }

  async function cancelInvite(invite: TrainerInviteDto) {
    if (!window.confirm(uk ? `Скасувати код від ${dayText(invite.createdAt.slice(0, 10), true)}? Підключитися за ним уже не вийде.` : `Cancel the code from ${dayText(invite.createdAt.slice(0, 10), false)}? It will stop working.`)) return;
    if (!await change(`${INVITES}/${encodeURIComponent(invite.id)}`, "DELETE")) return;
    if (created?.id === invite.id) setCreated(null);
    invites.reload();
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setError(uk ? "Не вдалося скопіювати. Виділіть код і скопіюйте вручну." : "Could not copy. Select the code and copy it by hand.");
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.navRow}><Link className={styles.brand} href="/dashboard">BodyCast</Link><AppNav active="trainer" /></div>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Кабінет тренера" : "Trainer area"}</p>
          <h1>{uk ? "Підопічні" : "Trainees"}</h1>
        </div>
        {trainees.data && <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => void createInvite()}>{uk ? "+ Запросити" : "+ Invite"}</button>}
      </header>
      {error && <p className={styles.error} role="alert">{error}</p>}

      {created && (
        <section className={styles.invite} aria-labelledby="new-code-title">
          <h2 id="new-code-title">{uk ? "Код для підопічного" : "Code for a trainee"}</h2>
          <div className={styles.codeRow}>
            <output className={styles.code}>{created.code}</output>
            <button type="button" className={styles.secondaryButton} onClick={() => void copyCode(created.code)}>{copied ? (uk ? "Скопійовано" : "Copied") : (uk ? "Скопіювати" : "Copy")}</button>
            <button type="button" className={styles.secondaryButton} onClick={() => setCreated(null)}>{uk ? "Сховати" : "Hide"}</button>
          </div>
          <p>{uk
            ? `Підопічний вводить його у «Профіль → Тренер» і погоджується. Код спрацює один раз, діє ${TRAINER_INVITE_DAYS} днів. Збережіть його зараз: повторно він не показується.`
            : `The trainee enters it in Profile → Trainer and agrees. It works once, for ${TRAINER_INVITE_DAYS} days. Save it now: it is not shown again.`}</p>
        </section>
      )}

      {trainees.loading && <p className={styles.status} role="status">{uk ? "Завантажуємо підопічних…" : "Loading trainees…"}</p>}
      {trainees.error === "failed" && <p className={styles.error} role="alert">{uk ? "Не вдалося завантажити список." : "Could not load the list."} <button type="button" className={styles.textButton} onClick={trainees.reload}>{uk ? "Повторити" : "Retry"}</button></p>}
      {notTrainer && (
        <section className={styles.empty}>
          <h2>{uk ? "Режим тренера вимкнений" : "Trainer mode is off"}</h2>
          <p>{uk ? "Увімкніть «Я тренер» у профілі, щоб запрошувати підопічних." : "Turn on “I am a trainer” in the profile to invite trainees."}</p>
          <Link className={styles.secondaryButton} href="/settings/profile?tab=trainer">{uk ? "Відкрити профіль" : "Open profile"}</Link>
        </section>
      )}
      {trainees.data?.trainees.length === 0 && (
        <section className={styles.empty}>
          <h2>{uk ? "Поки нікого немає" : "Nobody here yet"}</h2>
          <p>{uk ? "Натисніть «Запросити» й передайте код людині, яку тренуєте." : "Press Invite and give the code to the person you train."}</p>
        </section>
      )}
      {trainees.data && trainees.data.trainees.length > 0 && (
        <ul className={styles.cards}>
          {trainees.data.trainees.map((trainee) => <li key={trainee.linkId}><TraineeCard trainee={trainee} uk={uk} /></li>)}
        </ul>
      )}

      {waiting.length > 0 && (
        <section className={styles.waiting} aria-labelledby="waiting-title">
          <h2 id="waiting-title">{uk ? "Невикористані коди" : "Unused codes"}</h2>
          <ul>
            {waiting.map((invite) => (
              <li key={invite.id}>
                <span>{uk ? `Створено ${dayText(invite.createdAt.slice(0, 10), true)}, діє до ${dayText(invite.expiresAt.slice(0, 10), true)}` : `Created ${dayText(invite.createdAt.slice(0, 10), false)}, works until ${dayText(invite.expiresAt.slice(0, 10), false)}`}</span>
                <button type="button" className={styles.textButton} disabled={busy} onClick={() => void cancelInvite(invite)}>{uk ? "Скасувати" : "Cancel"}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function TraineeCard({ trainee, uk }: { trainee: TraineeSummaryDto; uk: boolean }) {
  const { training, nutrition } = trainee;
  const off = uk ? "вимкнено в підопічного" : "switched off by the trainee";
  return (
    <Link className={styles.card} href={`/trainer/${encodeURIComponent(trainee.linkId)}`}>
      <h2>{trainee.name}</h2>
      <dl>
        <div>
          <dt>{uk ? "Тренування" : "Training"}</dt>
          {training.enabled ? (
            <dd>
              <strong>{training.lastDate ? relativeDay(training.lastDate, todayInCalendarTimeZone(), uk) : (uk ? "давно не було" : "none lately")}</strong>
              <span>{uk ? `${training.workoutsLastDays} ${workoutsWord(training.workoutsLastDays, true)} за ${TRAINER_SUMMARY_DAYS} днів` : `${training.workoutsLastDays} ${workoutsWord(training.workoutsLastDays, false)} in ${TRAINER_SUMMARY_DAYS} days`}</span>
            </dd>
          ) : <dd><span>{off}</span></dd>}
        </div>
        <div>
          <dt>{uk ? "Харчування, в середньому за день" : "Nutrition, daily average"}</dt>
          {nutrition.enabled ? (
            <dd>
              <strong>{nutrition.averageKcal === null ? (uk ? "немає даних" : "no data") : `${numberText(nutrition.averageKcal, uk)} ${uk ? "ккал" : "kcal"}`}</strong>
              <span>
                {nutrition.targetKcal !== null && (uk ? `ціль ${numberText(nutrition.targetKcal, true)} · ` : `goal ${numberText(nutrition.targetKcal, false)} · `)}
                {uk ? `записано ${nutrition.daysWithData} з ${TRAINER_SUMMARY_DAYS} днів` : `${nutrition.daysWithData} of ${TRAINER_SUMMARY_DAYS} days logged`}
              </span>
            </dd>
          ) : <dd><span>{off}</span></dd>}
        </div>
      </dl>
    </Link>
  );
}
