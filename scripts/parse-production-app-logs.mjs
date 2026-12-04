import { TextDecoder } from "node:util";
import { pathToFileURL } from "node:url";

export const MAX_INPUT_BYTES = 4 * 1024 * 1024;
export const MAX_LINE_BYTES = 16 * 1024;
export const MAX_LINES = 20_000;

const EVENT_NAMES = Object.freeze([
  "application_startup",
  "health_sync_received",
  "health_sync_success",
  "health_sync_failed",
  "training_match_after_sync_failed",
  "stepper_reconciliation_after_sync_failed",
  "experimental_stepper_active_energy_shadow_failed",
  "experimental_strength_active_energy_refresh_failed",
  "experimental_stepper_glycogen_demand_shadow_failed",
  "experimental_ffm_retention_shadow_failed",
  "experimental_local_hypertrophy_response_shadow_failed",
  "experimental_glycogen_state_shadow_failed",
  "experimental_authoritative_muscle_suffix_rebuild_failed",
  "experimental_stepper_mass_window_refresh_failed",
  "active_energy_publication_blocked_by_dependency_refresh",
  "active_energy_publication_failed",
  "health_publication_retry_fence_restore_failed",
  "health_sync_retention_pruned",
  "health_sync_retention_prune_failed",
]);

const EVENT_NAME_SET = new Set(EVENT_NAMES);
const LEVELS = Object.freeze(["info", "warn", "error"]);
const LEVEL_SET = new Set(LEVELS);
const EMPTY_COUNTS = () => Object.fromEntries(EVENT_NAMES.map((event) => [event, 0]));

function validTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

/**
 * Parse the app's structured JSON log stream into a fixed-schema aggregate.
 * No source record fields are copied into the result.
 */
export function summarizeProductionAppLogs(input, options = {}) {
  const unavailable = options.unavailable === true;
  const explicitTruncation = options.truncated === true;
  const eventCounts = EMPTY_COUNTS();
  const levelCounts = { info: 0, warn: 0, error: 0 };
  const summary = {
    schemaVersion: 1,
    status: "complete",
    inputBytes: 0,
    linesSeen: 0,
    acceptedRecords: 0,
    malformedRecords: 0,
    rejectedRecords: 0,
    truncated: false,
    eventCounts,
    levelCounts,
  };

  if (unavailable || input === null || input === undefined) {
    summary.status = "unavailable";
    summary.truncated = explicitTruncation;
    return summary;
  }

  const sourceBytes = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  summary.inputBytes = Math.min(sourceBytes.byteLength, MAX_INPUT_BYTES);
  summary.truncated = explicitTruncation || sourceBytes.byteLength > MAX_INPUT_BYTES;
  const boundedBytes = sourceBytes.subarray(0, MAX_INPUT_BYTES);

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(boundedBytes);
  } catch {
    summary.malformedRecords = 1;
    summary.status = "partial";
    return summary;
  }

  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const processCount = Math.min(lines.length, MAX_LINES);
  if (lines.length > MAX_LINES) summary.truncated = true;

  for (let index = 0; index < processCount; index += 1) {
    const line = lines[index];
    summary.linesSeen += 1;
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
      summary.malformedRecords += 1;
      continue;
    }

    let record;
    try {
      record = JSON.parse(line);
    } catch {
      summary.malformedRecords += 1;
      continue;
    }

    if (record === null || typeof record !== "object" || Array.isArray(record)
      || !validTimestamp(record.timestamp) || !LEVEL_SET.has(record.level)
      || typeof record.event !== "string" || record.event.length > 100) {
      summary.malformedRecords += 1;
      continue;
    }

    if (!EVENT_NAME_SET.has(record.event)) {
      summary.rejectedRecords += 1;
      continue;
    }

    summary.acceptedRecords += 1;
    eventCounts[record.event] += 1;
    levelCounts[record.level] += 1;
  }

  if (summary.truncated || summary.malformedRecords > 0 || summary.rejectedRecords > 0) {
    summary.status = "partial";
  }
  return summary;
}

async function readStdinBounded(stream) {
  const chunks = [];
  let byteLength = 0;
  let truncated = false;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const remaining = MAX_INPUT_BYTES - byteLength;
    if (bytes.byteLength > remaining) {
      if (remaining > 0) chunks.push(bytes.subarray(0, remaining));
      byteLength += Math.max(remaining, 0);
      truncated = true;
    } else {
      chunks.push(bytes);
      byteLength += bytes.byteLength;
    }
  }
  return { input: Buffer.concat(chunks, byteLength), truncated };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const unavailable = process.argv.includes("--unavailable");
  const { input, truncated } = unavailable
    ? { input: null, truncated: false }
    : await readStdinBounded(process.stdin);
  process.stdout.write(`${JSON.stringify(summarizeProductionAppLogs(input, { unavailable, truncated }))}\n`);
}
