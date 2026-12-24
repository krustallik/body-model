import { errorDiagnosticFields, logEvent, onErrorEvent, type SafeFields } from "@/lib/logger";
import { sendTransactionalEmail, transactionalEmailConfigured } from "@/lib/transactional-email";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { dueSignals, HEARTBEAT, ownerLetter } from "./operations-signal";
import {
  claimForLetter, findOwnerEmail, listSignals, recordErrorSignals, recordHeartbeat, releaseClaim, type ErrorSignal,
} from "./operations-signal.repository";

const FLUSH_DELAY_MS = 10_000;
const LETTER_POLL_MS = 5 * 60_000;
const HEARTBEAT_INTERVAL_MS = 10 * 60_000;

function detailOf(fields: SafeFields): string | null {
  const text = [fields.errorType, fields.errorCode, fields.errorFrame].filter((value) => typeof value === "string").join(" ");
  return text === "" ? null : text.slice(0, 300);
}

/** Collects error events in memory and stores their counts a few seconds later, so an error burst costs one write. */
export function recordErrorsForOwner(): void {
  const waiting = new Map<string, ErrorSignal>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function flush(): Promise<void> {
    timer = null;
    const signals = [...waiting.values()];
    waiting.clear();
    try {
      await recordErrorSignals(signals);
    } catch (error) {
      // A warning on purpose: an error event here would call this recorder again.
      logEvent("warn", "owner_alert_record_failed", errorDiagnosticFields(error));
    }
  }

  onErrorEvent((event, fields) => {
    const name = (typeof fields.route === "string" ? `${event} ${fields.route}` : event).slice(0, 160);
    waiting.set(name, { name, count: (waiting.get(name)?.count ?? 0) + 1, detail: detailOf(fields), lastSeenAt: new Date() });
    if (timer === null) {
      timer = setTimeout(() => void flush(), FLUSH_DELAY_MS);
      timer.unref?.();
    }
  });
}

/** Sends one letter about everything that is due. Returns how many problems it named. */
export async function sendDueOwnerLetter(now = new Date()): Promise<number> {
  const due = dueSignals(await listSignals(), now);
  if (due.length === 0) return 0;
  const email = await findOwnerEmail();
  if (email === null) return 0;
  const claimed = [];
  for (const row of due) if (await claimForLetter(row, now)) claimed.push(row);
  if (claimed.length === 0) return 0;
  try {
    await sendTransactionalEmail({ email, ...ownerLetter(claimed, DEFAULT_TIME_ZONE) });
  } catch (error) {
    for (const row of claimed) await releaseClaim(row, now);
    throw error;
  }
  return claimed.length;
}

function repeat(name: string, intervalMs: number, task: () => Promise<unknown>): void {
  const run = () => void task().catch((error: unknown) => logEvent("warn", name, errorDiagnosticFields(error)));
  run();
  setInterval(run, intervalMs).unref?.();
}

export function startOwnerLetters(): void {
  if (transactionalEmailConfigured()) repeat("owner_alert_letter_failed", LETTER_POLL_MS, () => sendDueOwnerLetter());
}

export function startWorkerHeartbeat(): void {
  repeat("worker_heartbeat_failed", HEARTBEAT_INTERVAL_MS, () => recordHeartbeat(HEARTBEAT.worker, new Date()));
}
