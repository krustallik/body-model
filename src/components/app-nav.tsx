"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/i18n-provider";
import { useHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import { resolveFeatureAvailability } from "@/modules/profile/feature-availability";
import styles from "./app-nav.module.css";

type NavKey = "dashboard" | "history" | "calorieDiary" | "training" | "bodyMap" | "forecast" | "goal" | "diagnostics" | "trainer" | "profile";

export function AppNav({ active }: { active: NavKey }) {
  const { locale } = useI18n();
  const labels = locale === "uk"
    ? { dashboard: "Огляд", history: "Історія", calorieDiary: "Харчування", training: "Тренування", bodyMap: "Карта тіла", forecast: "Прогноз", goal: "Ціль", diagnostics: "Стан моделі", trainer: "Підопічні", profile: "Профіль", aria: "Основна навігація" }
    : { dashboard: "Dashboard", history: "History", calorieDiary: "Nutrition", training: "Training", bodyMap: "Body Map", forecast: "Forecast", goal: "Goal", diagnostics: "Model status", trainer: "Trainees", profile: "Profile", aria: "Primary navigation" };

  // Until the saved switches arrive every tab stays visible; a switched-off module then leaves the bar.
  const { preferences, loaded, trainerMode } = useHealthSyncPreferences();
  const tabs: Partial<Record<NavKey, boolean>> = resolveFeatureAvailability(preferences).tabs;

  const items: { key: NavKey; href: string; label: string }[] = [
    { key: "dashboard", href: "/dashboard", label: labels.dashboard },
    { key: "history", href: "/history", label: labels.history },
    { key: "calorieDiary", href: "/calorie-diary", label: labels.calorieDiary },
    { key: "training", href: "/training", label: labels.training },
    { key: "bodyMap", href: "/body-map", label: labels.bodyMap },
    { key: "forecast", href: "/forecast", label: labels.forecast },
    { key: "goal", href: "/goal", label: labels.goal },
    { key: "diagnostics", href: "/diagnostics", label: labels.diagnostics },
    // Only for a person who switched the trainer mode on; it never flashes for anyone else.
    ...(trainerMode || active === "trainer" ? [{ key: "trainer" as const, href: "/trainer", label: labels.trainer }] : []),
    { key: "profile", href: "/settings/profile", label: labels.profile },
  ];

  return (
    <nav className={styles.nav} aria-label={labels.aria}>
      {items.filter((item) => !loaded || tabs[item.key] !== false).map((item) => {
        const isActive = active === item.key;
        return (
          <Link
            key={item.key}
            className={isActive ? styles.active : undefined}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
