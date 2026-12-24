"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AppNav } from "@/components/app-nav";
import { useHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import { useI18n } from "@/i18n/i18n-provider";
import { resolveFeatureAvailability } from "@/modules/profile/feature-availability";
import styles from "./module-gate.module.css";

type GatedTab = "calorieDiary" | "training" | "bodyMap" | "forecast" | "goal" | "diagnostics";

/** The switch that brings each module back, as the profile names it. */
const MODULES: Record<GatedTab, { uk: [module: string, switchName: string]; en: [module: string, switchName: string] }> = {
  calorieDiary: { uk: ["Харчування", "Харчування"], en: ["Nutrition", "Nutrition"] },
  training: { uk: ["Тренування", "Тренування"], en: ["Training", "Training"] },
  bodyMap: { uk: ["Карта тіла", "Тренування"], en: ["Body Map", "Training"] },
  forecast: { uk: ["Прогноз", "Вага"], en: ["Forecast", "Weight"] },
  goal: { uk: ["Ціль", "Вага"], en: ["Goal", "Weight"] },
  diagnostics: { uk: ["Стан моделі", "Вага"], en: ["Model status", "Weight"] },
};

/**
 * A saved link or a bookmark can still open a module that the person switched off. The page then says so and points at
 * the switch. The page itself shows while the switches load, so nobody waits for them.
 */
export function ModuleGate({ tab, children }: { tab: GatedTab; children: ReactNode }) {
  const uk = useI18n().locale === "uk";
  const { preferences, loaded } = useHealthSyncPreferences();
  if (!loaded || resolveFeatureAvailability(preferences).tabs[tab]) return <>{children}</>;
  const [module, switchName] = MODULES[tab][uk ? "uk" : "en"];
  return (
    <main className={styles.page}>
      <AppNav active={tab} />
      <section className={styles.card}>
        <h1>{uk ? `Розділ «${module}» вимкнено` : `${module} is switched off`}</h1>
        <p>
          {uk
            ? `Ваші дані збережено. Щоб повернути розділ, увімкніть «${switchName}» у профілі.`
            : `Your data is kept. To bring the section back, switch “${switchName}” on in your profile.`}
        </p>
        <Link href="/settings/profile">{uk ? "Відкрити профіль" : "Open profile"}</Link>
      </section>
    </main>
  );
}
