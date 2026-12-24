import { internalErrorResponse } from "@/lib/http/internal-error";
import { validationResponse } from "@/modules/days/day.http";
import { CalendarDateSchema } from "@/modules/days/day.schema";
import { SleepRepository } from "@/modules/health/sleep.repository";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { localDemoSleepForDate } from "@/modules/demo/local-demo-data";
import { getSessionPrincipal } from "@/modules/auth/access";
import { maskSleepSummary } from "@/modules/days/health-preferences-mask";
import { profileRepository } from "@/modules/profile/profile.repository";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const date = CalendarDateSchema.safeParse(url.searchParams.get("date"));
  const fallbackLatest = url.searchParams.get("fallback") === "latest";
  if (isLocalDemoMode()) {
    if (!date.success) return validationResponse(date.error);
    return Response.json({ date: date.data, sleep: localDemoSleepForDate(date.data) });
  }
  // Authenticate before validating input so a visitor without a session learns nothing about the route.
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!date.success) return validationResponse(date.error);

  try {
    const repo = new SleepRepository(principal.profileId);
    const [summary, healthSyncPreferences] = await Promise.all([
      repo.summaryForDate(date.data),
      profileRepository.getHealthSyncPreferences(principal.profileId),
    ]);
    let resolvedDate = date.data;
    let resolvedSummary = summary;
    let resolvedFromFallback = false;
    if (fallbackLatest && !resolvedSummary && healthSyncPreferences.sleepDuration) {
      const latest = await repo.latestSummaryOnOrBefore(date.data);
      if (latest) {
        resolvedSummary = latest;
        resolvedDate = latest.sleepDate;
        resolvedFromFallback = latest.sleepDate !== date.data;
      }
    }
    const masked = maskSleepSummary(resolvedSummary, healthSyncPreferences);
    return Response.json(resolvedFromFallback
      ? { date: resolvedDate, sleep: masked, resolvedFromFallback: true }
      : { date: resolvedDate, sleep: masked });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/sleep");
  }
}
