/** What the program tells its owner: errors that repeat, and signs of life that stopped. Pure rules and text. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Counting starts again after a quiet day, so rare one-off errors never add up to a letter. */
export const ERROR_COUNT_WINDOW_MS = DAY;
const REPEATS_BEFORE_LETTER = 3;
const LETTER_INTERVAL_MS = DAY;

/** These mean that work stopped, so one is enough. */
const URGENT_ERRORS = new Set([
  "training_refresh_gave_up_until_next_slot",
  "training_refresh_job_stuck",
  "database_backup_failed",
]);

export const HEARTBEAT = { backup: "database_backup", worker: "background_worker" } as const;

/** Longest normal silence. The backup runs once a day; the worker reports every ten minutes. */
const LONGEST_SILENCE_MS: Record<string, number> = {
  [HEARTBEAT.backup]: 36 * HOUR,
  [HEARTBEAT.worker]: HOUR,
};

export type OperationsSignalRow = {
  name: string;
  kind: string;
  occurrences: number;
  lastSeenAt: Date;
  lastDetail: string | null;
  notifiedAt: Date | null;
};

const LABELS: Record<string, string> = {
  [HEARTBEAT.backup]: "Немає свіжої резервної копії бази",
  [HEARTBEAT.worker]: "Фонові розрахунки не працюють",
  database_backup_failed: "Резервна копія бази не вдалася",
  training_refresh_gave_up_until_next_slot: "Перерахунок моделі не вдався кілька разів поспіль",
  training_refresh_job_stuck: "Перерахунок моделі завис",
  training_refresh_worker_failed: "Помилка перерахунку моделі",
  health_sync_failed: "Дані з телефону не збереглися",
  health_sync_refresh_worker_failed: "Дані з телефону не потрапили в розрахунок",
};

function label(name: string): string {
  const route = name.match(/^(?:api_internal_error|request_failed) (.+)$/)?.[1];
  return route ? `Помилка сервера: ${route}` : LABELS[name] ?? name;
}

export function dueSignals(rows: readonly OperationsSignalRow[], now: Date): OperationsSignalRow[] {
  return rows.filter((row) => {
    const sinceLetter = row.notifiedAt === null ? Infinity : now.getTime() - row.notifiedAt.getTime();
    if (row.kind === "heartbeat") {
      const longest = LONGEST_SILENCE_MS[row.name];
      if (longest === undefined || now.getTime() - row.lastSeenAt.getTime() <= longest) return false;
      return sinceLetter >= LETTER_INTERVAL_MS || row.notifiedAt! < row.lastSeenAt;
    }
    return sinceLetter >= LETTER_INTERVAL_MS && row.occurrences >= (URGENT_ERRORS.has(row.name) ? 1 : REPEATS_BEFORE_LETTER);
  });
}

function formatTime(value: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("uk-UA", { dateStyle: "medium", timeStyle: "short", timeZone }).format(value);
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

export function ownerLetter(rows: readonly OperationsSignalRow[], timeZone: string): { subject: string; text: string; html: string } {
  const lines = rows.map((row) => ({
    title: label(row.name),
    note: row.kind === "heartbeat"
      ? `Востаннє було ${formatTime(row.lastSeenAt, timeZone)}.`
      : `Скільки разів: ${row.occurrences}. Востаннє ${formatTime(row.lastSeenAt, timeZone)}.${row.lastDetail ? ` Деталі для розробника: ${row.lastDetail}` : ""}`,
  }));
  const footer = "Про ту саму проблему наступний лист прийде не раніше ніж за добу.";
  return {
    subject: rows.length === 1 ? `BodyCast: ${lines[0]!.title}` : `BodyCast: проблем на сайті ${rows.length}`,
    text: [...lines.map((line) => `${line.title}\n${line.note}`), footer].join("\n\n"),
    html: `<!doctype html><html lang="uk"><body style="font-family:Arial,sans-serif;line-height:1.5">${lines
      .map((line) => `<p><b>${escapeHtml(line.title)}</b><br>${escapeHtml(line.note)}</p>`).join("")}<p style="color:#666">${footer}</p></body></html>`,
  };
}
