"use client";

import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import { useHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import type { ReactNode } from "react";
import styles from "./training.module.css";

/**
 * Pages that exist only for watch strength workouts. While the switch is off
 * they explain that and point at the setting; the data is kept.
 */
export function WatchStrengthGate({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const { preferences, loaded } = useHealthSyncPreferences();
  if (!loaded) return null;
  if (preferences.watchForStrengthTraining) return <>{children}</>;
  return (
    <main className={styles.page}>
      <div className={styles.navRow}>
        <strong>BodyCast</strong>
        <AppNav active="training" />
      </div>
      <header className={styles.header}>
        <div>
          <h1>{uk ? "Силові з годинника вимкнено" : "Watch strength workouts are off"}</h1>
          <p className={styles.intro}>
            {uk
              ? "Ця сторінка працює із силовими тренуваннями з годинника. Збережені дані не видалено: увімкніть перемикач у профілі, і вони повернуться."
              : "This page works with strength workouts recorded by your watch. Saved data is kept: switch it on in your profile and it comes back."}
          </p>
        </div>
        <div className={styles.rowActions}>
          <Link className={styles.primaryButton} href="/settings/profile">{uk ? "Відкрити профіль" : "Open profile"}</Link>
          <Link className={styles.secondaryButton} href="/training">{uk ? "До тренувань" : "Back to training"}</Link>
        </div>
      </header>
    </main>
  );
}
