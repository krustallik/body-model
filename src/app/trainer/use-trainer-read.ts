"use client";

import { useCallback, useEffect, useState } from "react";

/** The server's reason for a refused read; "failed" covers everything the person can only retry. */
export type TrainerReadError = "not_found" | "not_a_trainer" | "module_off" | "failed";
type Settled<T> = { key: string; data: T | null; error: TrainerReadError | null };

const KNOWN: readonly string[] = ["not_found", "not_a_trainer", "module_off"];

/** Reads one trainer endpoint. An answer that arrives after the address changed is dropped. */
export function useTrainerRead<T>(url: string): { data: T | null; error: TrainerReadError | null; loading: boolean; reload: () => void } {
  const [revision, setRevision] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const key = `${revision}:${url}`;

  useEffect(() => {
    const controller = new AbortController();
    const settle = (data: T | null, error: TrainerReadError | null) => {
      if (!controller.signal.aborted) setSettled({ key, data, error });
    };
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.ok) return settle(await response.json() as T, null);
        const { error } = await response.json().catch(() => ({})) as { error?: string };
        settle(null, error !== undefined && KNOWN.includes(error) ? error as TrainerReadError : "failed");
      })
      .catch(() => settle(null, "failed"));
    return () => controller.abort();
  }, [key, url]);

  const current = settled?.key === key ? settled : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: current === null, reload: useCallback(() => setRevision((value) => value + 1), []) };
}
