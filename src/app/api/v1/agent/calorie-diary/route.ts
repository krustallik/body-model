import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { AgentQuickEntrySchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { consumeApplicationAuthLimit } from "@/modules/auth/rate-limit";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { z } from "zod";

export const dynamic = "force-dynamic";

// The agent authenticates with its own bearer key, never with a cookie, so any origin may call it.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, idempotency-key",
  "access-control-max-age": "600",
};
const AGENT_LIMIT_PER_MINUTE = 60;

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/** Adds one quick calorie entry for the key's profile, marked as written by an AI agent. */
export async function POST(request: Request): Promise<Response> {
  const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
    Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store", ...extra } });
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const key = token ? await resolveCalorieAgentKey(token) : null;
  if (!key) return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
  const limit = await consumeApplicationAuthLimit(`bodycast:agent-calorie:${key.keyId}`, 60, AGENT_LIMIT_PER_MINUTE);
  if (!limit.allowed) return json({ error: "rate_limited" }, 429, { "retry-after": String(limit.retryAfter ?? 60) });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = AgentQuickEntrySchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const rawIdempotencyKey = request.headers.get("Idempotency-Key");
  if (rawIdempotencyKey === null) return json({ error: "idempotency_key_required" }, 428);
  const idempotencyKey = z.string().uuid().safeParse(rawIdempotencyKey);
  if (!idempotencyKey.success) return json({ error: "invalid_idempotency_key" }, 400);
  const { date, ...intake } = parsed.data;
  try {
    const entry = await calorieDiaryService.createQuick(key.profileId, { ...intake, date: date ?? todayInCalendarTimeZone() }, idempotencyKey.data, { aiAssisted: true });
    return json({ entry }, 201);
  } catch (error) {
    if (error instanceof Error && error.name === "DiaryIdempotencyConflictError") {
      return json({ error: "idempotency_key_payload_mismatch" }, 409);
    }
    return json({ error: "internal_error" }, 500);
  }
}
