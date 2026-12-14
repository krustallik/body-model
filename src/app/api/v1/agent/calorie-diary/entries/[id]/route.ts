import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { AgentEntryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { agentJson, agentPreflight, authorizeAgent } from "../../agent-http";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

// A diary entry id is a positive integer; anything else is an entry that does not exist.
const idFrom = (value: string): number | null => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

const NOT_FOUND = { error: "not_found" };

export function OPTIONS(): Response {
  return agentPreflight();
}

/** One entry of the key owner, with its day. Any entry, however it was written. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const id = idFrom((await context.params).id);
  if (id === null) return agentJson(NOT_FOUND, 404);
  try {
    const found = await calorieDiaryService.agentEntry(auth.profileId, id);
    return found ? agentJson(found) : agentJson(NOT_FOUND, 404);
  } catch {
    return agentJson({ error: "internal_error" }, 500);
  }
}

/**
 * Changes any entry of the key owner: name, day, meal, calories, protein, fat, carbs, fibre, and for a plain grams or
 * millilitres entry its amount. Values are for the whole entry. Setting the same values again changes nothing more.
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const id = idFrom((await context.params).id);
  if (id === null) return agentJson(NOT_FOUND, 404);
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = AgentEntryPatchSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const updated = await calorieDiaryService.agentUpdate(auth.profileId, id, parsed.data);
    return updated ? agentJson({ updated: true, ...updated }) : agentJson(NOT_FOUND, 404);
  } catch (error) {
    if (error instanceof Error && error.name === "DiaryQuickEntryAmountError") return agentJson({ error: "quick_entry_amount_locked" }, 422);
    if (error instanceof Error && error.name === "DiaryPortionAmountError") return agentJson({ error: "portion_entry_amount_locked" }, 422);
    return agentJson({ error: "internal_error" }, 500);
  }
}

/** Deletes any entry of the key owner. A second delete of the same entry answers 404, so nothing is deleted twice. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const id = idFrom((await context.params).id);
  if (id === null) return agentJson(NOT_FOUND, 404);
  try {
    const deleted = await calorieDiaryService.delete(auth.profileId, id);
    return deleted ? agentJson({ deleted: true, id }) : agentJson(NOT_FOUND, 404);
  } catch {
    return agentJson({ error: "internal_error" }, 500);
  }
}
