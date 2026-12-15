"use client";

import { useEffect, useState } from "react";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  resolveHealthSyncPreferences,
  type HealthSyncPreferences,
} from "@/modules/profile/profile.preferences";

type PreferencesState = { preferences: HealthSyncPreferences; loaded: boolean };

/**
 * The person's HealthSync switches for pages that are not served the switches
 * with their own data. Switches start as "all on" and `loaded` says whether the
 * saved values have arrived; parts that must never flash (device sections) wait
 * for `loaded`. A failed read keeps every switch on, so nothing disappears by accident.
 */
const CHANGED_EVENT = "bodycast:health-sync-preferences";

/**
 * Tells every mounted navigation and page about switches the person just saved,
 * so a switched-off tab leaves the bar without a reload. `stored` is the server's
 * saved JSON, resolved here the same way as on load.
 */
export function publishHealthSyncPreferences(stored: unknown): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: resolveHealthSyncPreferences(stored) }));
}

export function useHealthSyncPreferences(): PreferencesState {
  const [state, setState] = useState<PreferencesState>({ preferences: { ...HEALTH_SYNC_PREFERENCE_DEFAULTS }, loaded: false });

  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<HealthSyncPreferences>).detail;
      if (detail) setState((current) => ({ ...current, preferences: detail, loaded: true }));
    };
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/profile", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = await response.json() as { profile?: { healthSyncPreferences?: unknown } | null };
        return body.profile?.healthSyncPreferences ?? null;
      })
      .then((stored) => {
        if (!controller.signal.aborted) setState({ preferences: resolveHealthSyncPreferences(stored), loaded: true });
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
