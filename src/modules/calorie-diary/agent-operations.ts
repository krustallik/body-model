import { reportInternalErrorQuietly } from "@/lib/http/internal-error";
import { z } from "zod";
import { validateNewProductName } from "./agent-batch-rules";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { agentFibreInstruction } from "./agent-fibre-instruction";
import { agentNormsService } from "./agent-norms.service";
import { calorieDiaryService } from "./calorie-diary.service";
import { AgentDiaryRangeQuerySchema, AgentEntryPatchSchema, AgentQuickEntrySchema, type DiaryEntryDto } from "./calorie-diary.schema";

/**
 * What the agent operations answer: an HTTP-style status and a JSON body. The Agent REST routes and the MCP connector both
 * turn this into their own response, so the rules, the validation and the error meanings live here once.
 */
export type AgentOutcome = { status: number; body: unknown };

const out = (status: number, body: unknown): AgentOutcome => ({ status, body });
const NOT_FOUND = out(404, { error: "not_found" });
function internal(error: unknown, operation: string): AgentOutcome {
  reportInternalErrorQuietly(error, `agent diary: ${operation}`);
  return out(500, { error: "internal_error", message: "The entry could not be saved; try again later." });
}

/** How long an identical entry from the same profile is refused as a probable double send (MCP add_entry). */
export const AGENT_DUPLICATE_WINDOW_MS = 2 * 60 * 1000;

function validation(error: z.ZodError): AgentOutcome {
  return out(400, { error: "validation_error", details: error.issues.map(({ path, message, code }) => ({ path, message, code })) });
}

// A diary entry id is a positive integer; anything else is an entry that does not exist.
export function agentEntryId(value: string | number): number | null {
  const text = String(value);
  return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) && Number(text) > 0 ? Number(text) : null;
}

type AddOptions = {
  // The caller's Idempotency-Key as received; null when it sent none.
  idempotencyKey: string | null;
  // MCP only: refuse an identical entry written within the window unless force is set. Absent for the REST route.
  duplicateGuard?: { now: Date; force: boolean };
};

// A model that retries may change case or Unicode form of the name; the same meal, day and values is still the same entry.
const sameName = (a: string, b: string): boolean => a.normalize("NFC").trim().toLowerCase() === b.normalize("NFC").trim().toLowerCase();

const sameNumber = (a: number | null, b: number): boolean => a !== null && Math.abs(a - b) < 1e-6;

function isSameEntry(entry: DiaryEntryDto, input: { name: string; mealSlot: string; caloriesKcal: number; proteinG: number; fatG: number; carbsG: number; fibreG: number }): boolean {
  return sameName(entry.name, input.name) && entry.mealSlot === input.mealSlot
    && sameNumber(entry.caloriesKcal, input.caloriesKcal) && sameNumber(entry.proteinG, input.proteinG)
    && sameNumber(entry.fatG, input.fatG) && sameNumber(entry.carbsG, input.carbsG) && sameNumber(entry.fibreG, input.fibreG);
}

export const agentOperations = {
  async norms(profileId: number): Promise<AgentOutcome> {
    try {
      return out(200, await agentNormsService.get(profileId));
    } catch (error) {
      return internal(error, "norms");
    }
  },

  async range(profileId: number, query: unknown): Promise<AgentOutcome> {
    const parsed = AgentDiaryRangeQuerySchema.safeParse(query);
    if (!parsed.success) return validation(parsed.error);
    try {
      return out(200, await calorieDiaryService.range(profileId, parsed.data));
    } catch (error) {
      return internal(error, "range");
    }
  },

  async get(profileId: number, id: number | null): Promise<AgentOutcome> {
    if (id === null) return NOT_FOUND;
    try {
      const found = await calorieDiaryService.agentEntry(profileId, id);
      return found ? out(200, found) : NOT_FOUND;
    } catch (error) {
      return internal(error, "get");
    }
  },

  /** Adds one quick entry marked as written by an AI agent. Fibre is required: without it nothing is stored. */
  async add(profileId: number, body: unknown, options: AddOptions): Promise<AgentOutcome> {
    const parsed = AgentQuickEntrySchema.safeParse(body);
    if (!parsed.success) return validation(parsed.error);
    const rawName = typeof body === "object" && body !== null && "name" in body && typeof body.name === "string" ? body.name : parsed.data.name;
    const name = validateNewProductName(rawName);
    if (!name.ok) return out(422, { error: "name_not_specific", reason: name.reason, message: "The name is not specific to one food; use a single food name without a size." });
    const { fibreG } = parsed.data;
    if (fibreG === undefined || fibreG === null) return out(200, agentFibreInstruction());
    if (parsed.data.quickReason !== "unidentified_dish") return out(422, { error: "quick_reason_required", message: "Use a catalog product unless the dish cannot reasonably be identified." });
    if (parsed.data.quickReason !== "unidentified_dish") return out(422, { error: "quick_reason_required", message: "Use a catalog product unless the dish cannot reasonably be identified." });
    if (options.idempotencyKey === null) return out(428, { error: "idempotency_key_required", message: "The idempotency key is missing; send a UUID key." });
    const idempotencyKey = z.string().uuid().safeParse(options.idempotencyKey);
    if (!idempotencyKey.success) return out(400, { error: "invalid_idempotency_key" });
    const { date, quickReason: _reason, ...intake } = parsed.data;
    const day = date ?? todayInCalendarTimeZone();
    try {
      const guard = options.duplicateGuard;
      // A repeat of a key already used is the idempotent replay (or its payload conflict), which the create settles.
      if (guard && !guard.force && !(await calorieDiaryService.hasOperation(profileId, idempotencyKey.data))) {
        const recent = await calorieDiaryService.recentAgentEntries(profileId, day, new Date(guard.now.getTime() - AGENT_DUPLICATE_WINDOW_MS));
        const same = recent.find((entry) => isSameEntry(entry, { ...intake, fibreG }));
        if (same) {
          return out(409, {
            error: "duplicate_entry",
            message: "An identical entry (same name, meal, day and values) was written a moment ago, so nothing was saved. If the user really ate it twice, call add_entry again with force=true.",
            existingEntryId: same.id,
          });
        }
      }
      const entry = await calorieDiaryService.createQuick(profileId, { ...intake, fibreG, date: day }, idempotencyKey.data, { aiAssisted: true });
      return out(201, { written: true, entry });
    } catch (error) {
      if (error instanceof Error && error.name === "DiaryIdempotencyConflictError") return out(409, { error: "idempotency_key_payload_mismatch", message: "The key was used with different data; use a new key." });
      return internal(error, "add");
    }
  },

  async update(profileId: number, id: number | null, body: unknown): Promise<AgentOutcome> {
    if (id === null) return NOT_FOUND;
    const parsed = AgentEntryPatchSchema.safeParse(body);
    if (!parsed.success) return validation(parsed.error);
    try {
    if (parsed.data.name !== undefined && !validateNewProductName(parsed.data.name).ok) {
      const current = await calorieDiaryService.agentEntry(profileId, id);
      if (!current) return NOT_FOUND;
      if (current.entry.name !== parsed.data.name) return out(422, { error: "name_not_specific", message: "Use a food name containing letters and spaces." });
    }
      const updated = await calorieDiaryService.agentUpdate(profileId, id, parsed.data);
      return updated ? out(200, { updated: true, ...updated }) : NOT_FOUND;
    } catch (error) {
      if (error instanceof Error && error.name === "DiaryQuickEntryAmountError") return out(422, { error: "quick_entry_amount_locked", message: "The amount cannot be changed for a quick entry; update its nutrients instead." });
      if (error instanceof Error && error.name === "DiaryPortionAmountError") return out(422, { error: "portion_entry_amount_locked", message: "The amount cannot be changed for a portion entry; update its nutrients instead." });
      return internal(error, "update");
    }
  },

  /** Deletes any entry of the profile. A second delete of the same entry answers 404, so nothing is deleted twice. */
  async remove(profileId: number, id: number | null): Promise<AgentOutcome> {
    if (id === null) return NOT_FOUND;
    try {
      const deleted = await calorieDiaryService.delete(profileId, id);
      return deleted ? out(200, { deleted: true, id }) : NOT_FOUND;
    } catch (error) {
      return internal(error, "remove");
    }
  },
};
