import { useEffect, useRef } from "react";

const FIRST_DELAY_MS = 3_000;
const LONGEST_DELAY_MS = 60_000;

/**
 * Sends an entry that waits on this device again by itself: at once when the connection is back or the person returns
 * to the page, otherwise after a growing pause. The entry carries its operation key, so a repeat never writes it twice.
 */
export function useResendWhenOnline(waitingId: string | null, resend: () => void): void {
  const latest = useRef(resend);
  useEffect(() => { latest.current = resend; });

  useEffect(() => {
    if (waitingId === null) return;
    let delay = FIRST_DELAY_MS;
    let timer = 0;
    const attempt = () => { if (navigator.onLine !== false && !document.hidden) latest.current(); };
    const plan = () => {
      timer = window.setTimeout(() => {
        attempt();
        delay = Math.min(delay * 2, LONGEST_DELAY_MS);
        plan();
      }, delay);
    };
    const now = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      delay = FIRST_DELAY_MS;
      attempt();
      plan();
    };
    plan();
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
    };
  }, [waitingId]);
}

/** What the person reads while a set waits. */
export function waitingSetMessage(uk: boolean): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return uk
      ? "Немає інтернету. Підхід збережено на цьому пристрої, він запишеться сам, коли з’явиться зв’язок."
      : "You are offline. The set is saved on this device and will be recorded by itself once the connection is back.";
  }
  return uk
    ? "Сервер ще не підтвердив підхід. Він збережений на цьому пристрої, спробуємо ще раз автоматично."
    : "The server has not confirmed the set yet. It is saved on this device and will be sent again automatically.";
}
