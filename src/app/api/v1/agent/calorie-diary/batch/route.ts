import { reportInternalError } from "@/lib/http/internal-error";
import { z } from "zod";
import { agentJson, agentPreflight, authorizeAgent, agentUnsupported } from "@/app/api/v1/agent/calorie-diary/agent-http";
import { runAgentBatch } from "@/modules/calorie-diary/agent-batch.service";
import { AgentBatchBodySchema } from "@/modules/calorie-diary/agent-batch-rules";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { readJson } from "@/modules/days/day.http";

export const dynamic = "force-dynamic";
export function OPTIONS(): Response { return agentPreflight(); }

/** Adds up to 30 entries across dates. Each entry is written on its own; the Idempotency-Key makes a retry safe. */
export async function POST(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const header = request.headers.get("idempotency-key");
  if (header === null) return agentJson({ error: "idempotency_key_required", message: "The idempotency key is missing; send a UUID key." }, 428);
  const batchKey = z.string().uuid().safeParse(header.trim());
  if (!batchKey.success) return agentJson({ error: "invalid_idempotency_key", message: "The idempotency key is invalid; send a UUID key." }, 400);
  const body = await readJson(request);
  if (body instanceof Response) return agentJson({ error: "validation_error", message: "The request is invalid; correct the details and try again." }, 400);
  const parsed = AgentBatchBodySchema.safeParse(body);
  if (!parsed.success) {
    return agentJson({ error: "validation_error", message: "The request is invalid; correct the details and try again.", details: parsed.error.issues.map(({ path, message, code }) => ({ path, message, code })) }, 400);
  }
  try {
    const outcome = await runAgentBatch({ profileId: auth.profileId, batchKey: batchKey.data, body: parsed.data });
    if (outcome.status === "in_progress") return agentJson({ error: "idempotency_key_in_progress", message: "The batch is in progress; retry the same request later." }, 409);
    if (outcome.status === "conflict") return agentJson({ error: "idempotency_key_payload_mismatch", message: "The key was used with different data; use a new key." }, 409);
    return agentJson({ date: outcome.date, results: outcome.results }, outcome.results.every(result => result.status === "error") ? 422 : 201);
  } catch (error) {
    reportInternalError(error, "POST v1/agent/calorie-diary/batch");
    return agentJson({ error: "internal_error", message: "The entry could not be saved; try again later." }, 500);
  }
}

const unsupported = agentUnsupported("POST, OPTIONS");
export const GET = unsupported;
export const HEAD = unsupported;
export const PUT = unsupported;
export const PATCH = unsupported;
export const DELETE = unsupported;
