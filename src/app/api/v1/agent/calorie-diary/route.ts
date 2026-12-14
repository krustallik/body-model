import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { agentFibreInstruction } from "@/modules/calorie-diary/agent-fibre-instruction";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { AgentDiaryRangeQuerySchema, AgentQuickEntrySchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { z } from "zod";
import { agentJson, agentPreflight, authorizeAgent } from "./agent-http";

export const dynamic = "force-dynamic";

const json = agentJson;

export function OPTIONS(): Response {
  return agentPreflight();
}

/**
 * Reads the key owner's diary for the days from `from` to `to`, both inclusive (YYYY-MM-DD, diary time zone).
 * Read-only. Days without entries are reported as having no data, never as zero.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const url = new URL(request.url);
  // A parameter may appear once only.
  if ([...new Set(url.searchParams.keys())].some((name) => url.searchParams.getAll(name).length !== 1)) {
    return json({ error: "validation_error" }, 400);
  }
  // Object.fromEntries defines each name as an own property. A plain assignment would treat "__proto__" as the prototype,
  // and the strict schema would then accept the request.
  const query = Object.fromEntries(url.searchParams.entries());
  const parsed = AgentDiaryRangeQuerySchema.safeParse(query);
  if (!parsed.success) {
    return json({ error: "validation_error", details: parsed.error.issues.map(({ path, message, code }) => ({ path, message, code })) }, 400);
  }
  try {
    return json(await calorieDiaryService.range(auth.profileId, parsed.data));
  } catch {
    return json({ error: "internal_error" }, 500);
  }
}

/** Adds one quick calorie entry for the key's profile, marked as written by an AI agent. */
export async function POST(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = AgentQuickEntrySchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  // Fibre is required here. A call made the old way gets an instruction, not an error, and nothing is written.
  const { fibreG } = parsed.data;
  if (fibreG === undefined || fibreG === null) return json(agentFibreInstruction());
  const rawIdempotencyKey = request.headers.get("Idempotency-Key");
  if (rawIdempotencyKey === null) return json({ error: "idempotency_key_required" }, 428);
  const idempotencyKey = z.string().uuid().safeParse(rawIdempotencyKey);
  if (!idempotencyKey.success) return json({ error: "invalid_idempotency_key" }, 400);
  const { date, ...intake } = parsed.data;
  try {
    const entry = await calorieDiaryService.createQuick(auth.profileId, { ...intake, fibreG, date: date ?? todayInCalendarTimeZone() }, idempotencyKey.data, { aiAssisted: true });
    return json({ written: true, entry }, 201);
  } catch (error) {
    if (error instanceof Error && error.name === "DiaryIdempotencyConflictError") {
      return json({ error: "idempotency_key_payload_mismatch" }, 409);
    }
    return json({ error: "internal_error" }, 500);
  }
}
