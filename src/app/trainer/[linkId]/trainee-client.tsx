"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import type { TraineeDto } from "@/modules/trainer/trainer.contract";
import { dayText } from "../trainer-format";
import { useTrainerRead } from "../use-trainer-read";
import { TraineeNutrition } from "./trainee-nutrition";
import { TraineeTraining } from "./trainee-training";
import styles from "../trainer.module.css";

export type TraineeTab = "training" | "nutrition";

/** One trainee, read-only. Which tab is open lives in the address, so Back and refresh keep it. */
export function TraineeClient({ linkId, tab }: { linkId: string; tab: TraineeTab }) {
  const router = useRouter();
  const { locale } = useI18n();
  const uk = locale === "uk";
  const base = `/api/v1/trainer/trainees/${encodeURIComponent(linkId)}`;
  const { data: trainee, error, loading, reload } = useTrainerRead<TraineeDto>(base);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState(false);

  async function removeTrainee(name: string) {
    if (!window.confirm(uk ? `Відключити підопічного «${name}»? Ви більше не бачитимете його даних. Щоб повернути доступ, потрібен новий код.` : `Disconnect “${name}”? You will no longer see their data. A new code is needed to connect again.`)) return;
    setLeaving(true);
    setLeaveError(false);
    try {
      const response = await fetch(base, { method: "DELETE", cache: "no-store" });
      if (!response.ok && response.status !== 404) throw new Error("disconnect failed");
      router.replace("/trainer");
    } catch {
      setLeaveError(true);
      setLeaving(false);
    }
  }

  const tabs: Array<{ key: TraineeTab; label: string; enabled: boolean }> = trainee ? [
    { key: "training", label: uk ? "Тренування" : "Training", enabled: trainee.trainingEnabled },
    { key: "nutrition", label: uk ? "Харчування" : "Nutrition", enabled: trainee.nutritionEnabled },
  ] : [];

  return (
    <main className={styles.page}>
      <div className={styles.navRow}><Link className={styles.brand} href="/dashboard">BodyCast</Link><AppNav active="trainer" /></div>
      <Link className={styles.back} href="/trainer">{uk ? "‹ Усі підопічні" : "‹ All trainees"}</Link>

      {loading && <p className={styles.status} role="status">{uk ? "Завантаження…" : "Loading…"}</p>}
      {error === "failed" && <p className={styles.error} role="alert">{uk ? "Не вдалося завантажити дані." : "Could not load the data."} <button type="button" className={styles.textButton} onClick={reload}>{uk ? "Повторити" : "Retry"}</button></p>}
      {error !== null && error !== "failed" && (
        <section className={styles.empty}>
          <h1>{uk ? "Доступу немає" : "No access"}</h1>
          <p>{uk ? "Підопічний відключився або посилання застаріло. Для нового підключення потрібен новий код." : "The trainee disconnected, or the link is old. A new code is needed to connect again."}</p>
        </section>
      )}

      {trainee && (
        <>
          <header className={styles.header}>
            <div>
              <p className={styles.eyebrow}>{uk ? `Підопічний з ${dayText(trainee.connectedAt.slice(0, 10), true)}` : `Trainee since ${dayText(trainee.connectedAt.slice(0, 10), false)}`}</p>
              <h1>{trainee.name}</h1>
            </div>
            <button type="button" className={styles.quietButton} disabled={leaving} onClick={() => void removeTrainee(trainee.name)}>{uk ? "Відключити" : "Disconnect"}</button>
          </header>
          {leaveError && <p className={styles.error} role="alert">{uk ? "Не вдалося відключити. Спробуйте ще раз." : "Could not disconnect. Please try again."}</p>}
          <nav className={styles.tabs} aria-label={uk ? "Дані підопічного" : "Trainee data"}>
            {tabs.map((item) => <Link key={item.key} href={`?tab=${item.key}`} replace scroll={false} aria-current={item.key === tab ? "page" : undefined}>{item.label}</Link>)}
          </nav>
          {!tabs.find((item) => item.key === tab)!.enabled
            ? <section className={styles.empty}><p>{uk ? "Підопічний вимкнув цей розділ у себе, тому його дані не показуються." : "The trainee switched this section off, so its data is not shown."}</p></section>
            : tab === "training" ? <TraineeTraining base={base} uk={uk} /> : <TraineeNutrition base={base} uk={uk} />}
        </>
      )}
    </main>
  );
}
