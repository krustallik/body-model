"use client";

import { useEffect, useState } from "react";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  resolveHealthSyncPreferences,
  type HealthSyncPreferences,
} from "@/modules/profile/profile.preferences";

type PreferencesState = { preferences: HealthSyncPreferences; loaded: boolean; trainerMode: boolean };

/**
 * The person's HealthSync switches for pages that are not served the switches
 * with their own data. Switches start as "all on" and `loaded` says whether the
 * saved values have arrived; parts that must never flash (device sections) wait
 * for `loaded`. A failed read keeps every switch on, so nothing disappears by accident.
 */
const CHANGED_EVENT = "bodycast:health-sync-preferences";
const TRAINER_MODE_EVENT = "bodycast:trainer-mode";

/**
 * Tells every mounted navigation and page about switches the person just saved,
 * so a switched-off tab leaves the bar without a reload. `stored` is the server's
 * saved JSON, resolved here the same way as on load.
 */
export function publishHealthSyncPreferences(stored: unknown): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: resolveHealthSyncPreferences(stored) }));
}

/** Tells every mounted navigation that the person just switched the trainer mode. */
export function publishTrainerMode(trainerMode: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TRAINER_MODE_EVENT, { detail: trainerMode }));
}

export function useHealthSyncPreferences(): PreferencesState {
  const [state, setState] = useState<PreferencesState>({ preferences: { ...HEALTH_SYNC_PREFERENCE_DEFAULTS }, loaded: false, trainerMode: false });

  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<HealthSyncPreferences>).detail;
      if (detail) setState((current) => ({ ...current, preferences: detail, loaded: true }));
    };
    const onTrainerMode = (event: Event) => {
      const trainerMode = (event as CustomEvent<boolean>).detail === true;
      setState((current) => ({ ...current, trainerMode }));
    };
    window.addEventListener(CHANGED_EVENT, onChanged);
    window.addEventListener(TRAINER_MODE_EVENT, onTrainerMode);
    return () => {
      window.removeEventListener(CHANGED_EVENT, onChanged);
      window.removeEventListener(TRAINER_MODE_EVENT, onTrainerMode);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/profile", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = await response.json() as { profile?: { healthSyncPreferences?: unknown; trainerMode?: unknown } | null };
        return body.profile ?? null;
      })
      .then((profile) => {
        if (controller.signal.aborted) return;
        setState({
          preferences: resolveHealthSyncPreferences(profile?.healthSyncPreferences ?? null),
          loaded: true,
          trainerMode: profile?.trainerMode === true,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState((current) => ({ ...current, loaded: true }));
      });
    return () => controller.abort();
  }, []);

  return state;
}

/** True only once the switch is known to be on. */
export function useWatchStrengthTrainingEnabled(): boolean {
  const { preferences, loaded } = useHealthSyncPreferences();
  return loaded && preferences.watchForStrengthTraining;
}
