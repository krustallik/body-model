import { readJson, validationResponse } from "@/modules/days/day.http";
import { ModelEpisodeNotFoundError, NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { forecastQaNow } from "@/app/api/forecast/qa-now";
import { GoalPlanningRequestSchema, type GoalPlanningRequest } from "@/modules/model-goal-planning/goal-planning.schema";
import { serializeGoalPlanningResult, toTargetSolverRequest } from "@/modules/model-goal-planning/goal-planning";
import { GOAL_STREAM_TYPE, type GoalOutcome, type GoalStreamLine } from "@/modules/model-goal-planning/goal-stream";
import { solveModelEpisodeTarget } from "@/modules/model-target-solver/model-target-solver.service";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";
import { tryAcquireOperation } from "@/lib/operation-gate";
import { getSessionPrincipal } from "@/modules/auth/access";

export const dynamic = "force-dynamic";

/** Nobody is waiting any more, so nobody reads this answer. */
const CLIENT_LEFT: GoalOutcome = { status: 499, body: { error: "goal_cancelled" } };

async function solveGoal(
  profileId: number,
  request: GoalPlanningRequest,
  options: { signal: AbortSignal; onProgress?: (fraction: number) => void },
): Promise<GoalOutcome> {
  try {
    const now = forecastQaNow();
    const result = await solveModelEpisodeTarget({
      ...toTargetSolverRequest(request),
      profileId,
      ...(now ? { now } : {}),
    }, undefined, options);
    return { status: 200, body: serializeGoalPlanningResult(request, result) };
  } catch (error) {
    if (options.signal.aborted) return CLIENT_LEFT;
    if (error instanceof NoActiveModelEpisodeError) return { status: 404, body: { error: "no_active_episode" } };
    if (error instanceof ModelEpisodeNotFoundError) return { status: 404, body: { error: "episode_not_found" } };
    if (error instanceof RangeError) return { status: 400, body: { error: "invalid_goal_date", message: error.message } };
    logEvent("error", "goal_planning_failed", errorDiagnosticFields(error));
    return { status: 500, body: { error: "goal_planning_failed" } };
  }
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = GoalPlanningRequestSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const release = tryAcquireOperation(`goal-solver:${principal.profileId}`);
  if (!release) return Response.json({ error: "operation_in_progress" }, { status: 429, headers: { "Retry-After": "1" } });

  if (!request.headers.get("accept")?.includes(GOAL_STREAM_TYPE)) {
    const outcome = await solveGoal(principal.profileId, parsed.data, { signal: request.signal }).finally(release);
    return Response.json(outcome.body, { status: outcome.status });
  }

  // The search takes seconds: the page gets its progress line by line, and closing the page stops it.
  const closed = new AbortController();
  const signal = AbortSignal.any([request.signal, closed.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: GoalStreamLine) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };
      send({ progress: 0 });
      send(await solveGoal(principal.profileId, parsed.data, {
        signal, onProgress: (progress) => send({ progress }),
      }).finally(release));
      if (!signal.aborted) controller.close();
    },
    cancel() { closed.abort(); },
  });
  return new Response(stream, { headers: { "Content-Type": GOAL_STREAM_TYPE, "Cache-Control": "no-store" } });
}
