import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { AgentDiaryRangeQuerySchema, AgentQuickEntrySchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { consumeApplicationAuthLimit } from "@/modules/auth/rate-limit";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { z } from "zod";

export const dynamic = "force-dynamic";

// The agent authenticates with its own bearer key, never with a cookie, so any origin may call it.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, idempotency-key",
  "access-control-max-age": "600",
};
// One key, one budget: reads and writes share the same per-minute limit.
const AGENT_LIMIT_PER_MINUTE = 60;

type AgentKey = NonNullable<Awaited<ReturnType<typeof resolveCalorieAgentKey>>>;

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store", ...extra } });
}

/** The key's profile, or the refusal: the same key check and per-key limit for every method. */
async function authorize(request: Request): Promise<AgentKey | Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const key = token ? await resolveCalorieAgentKey(token) : null;
  if (!key) return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
  const limit = await consumeApplicationAuthLimit(`bodycast:agent-calorie:${key.keyId}`, 60, AGENT_LIMIT_PER_MINUTE);
  if (!limit.allowed) return json({ error: "rate_limited" }, 429, { "retry-after": String(limit.retryAfter ?? 60) });
  return key;
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/**
 * Reads the key owner's diary for the days from `from` to `to`, both inclusive (YYYY-MM-DD, diary time zone).
 * Read-only. Days without entries are reported as having no data, never as zero.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await authorize(request);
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
  const auth = await authorize(request);
  if (auth instanceof Response) return auth;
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
    const entry = await calorieDiaryService.createQuick(auth.profileId, { ...intake, date: date ?? todayInCalendarTimeZone() }, idempotencyKey.data, { aiAssisted: true });
    return json({ entry }, 201);
  } catch (error) {
    if (error instanceof Error && error.name === "DiaryIdempotencyConflictError") {
      return json({ error: "idempotency_key_payload_mismatch" }, 409);
    }
    return json({ error: "internal_error" }, 500);
  }
}
