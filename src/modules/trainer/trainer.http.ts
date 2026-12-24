import { consumeApplicationAuthLimit } from "@/modules/auth/rate-limit";
import type { ConnectResult } from "./trainer.repository";

export const TRAINER_HEADERS = { "cache-control": "no-store" } as const;

const CODE_WINDOW_SECONDS = 600;
const CODE_ATTEMPTS = 20;

/** Slows down guessing: checking a code and connecting with it share one limit per profile. */
export async function limitCodeAttempts(profileId: number): Promise<Response | null> {
  const result = await consumeApplicationAuthLimit(`bodycast:trainer-code:profile:${profileId}`, CODE_WINDOW_SECONDS, CODE_ATTEMPTS);
  if (result.allowed) return null;
  return Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": String(result.retryAfter ?? CODE_WINDOW_SECONDS) } });
}

const CODE_ERROR_STATUS: Record<Exclude<ConnectResult, "connected">, number> = { invalid_code: 404, own_code: 422, already_connected: 409 };

export function codeErrorResponse(error: Exclude<ConnectResult, "connected">): Response {
  return Response.json({ error }, { status: CODE_ERROR_STATUS[error] });
}

/** A read of one trainee: 404 for a connection that is not the caller's, 403 for a module the trainee switched off. */
export function traineeReadResponse<T extends object>(result: T | "module_off" | null): Response {
  if (result === null) return Response.json({ error: "not_found" }, { status: 404 });
  if (result === "module_off") return Response.json({ error: "module_off" }, { status: 403 });
  return Response.json(result, { headers: TRAINER_HEADERS });
}
