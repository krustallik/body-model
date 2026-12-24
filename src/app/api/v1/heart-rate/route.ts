import { internalErrorResponse } from "@/lib/http/internal-error";
import { validationResponse } from "@/modules/days/day.http";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { CalendarDateSchema } from "@/modules/days/day.schema";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { localDemoHeartRateForDate } from "@/modules/demo/local-demo-data";
import { getSessionPrincipal } from "@/modules/auth/access";
import { emptyHeartRateDay } from "@/modules/days/health-preferences-mask";
import { profileRepository } from "@/modules/profile/profile.repository";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const date = CalendarDateSchema.safeParse(url.searchParams.get("date"));
  const fallbackLatest = url.searchParams.get("fallback") === "latest";
  if (isLocalDemoMode()) {
    if (!date.success) return validationResponse(date.error);
    return Response.json({ date: date.data, heartRate: localDemoHeartRateForDate(date.data) });
  }
  // Authenticate before validating input so a visitor without a session learns nothing about the route.
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!date.success) return validationResponse(date.error);

  try {
    const preferences = await profileRepository.getHealthSyncPreferences(principal.profileId);
    // A switched-off heart rate is not read at all; stored samples are kept for when it is switched back on.
    if (!preferences.heartRate) {
      return Response.json({ date: date.data, heartRate: emptyHeartRateDay() });
    }
    const repo = new DailyMetricRepository(principal.profileId);
    let resolvedDate = date.data;
    let heartRate = await repo.heartRateByDate(resolvedDate);
    let resolvedFromFallback = false;
    if (fallbackLatest && (heartRate?.sampleCount ?? 0) === 0) {
      const latestDate = await repo.latestHeartRateDateOnOrBefore(date.data);
      if (latestDate && latestDate !== date.data) {
        resolvedDate = latestDate;
        heartRate = await repo.heartRateByDate(latestDate);
        resolvedFromFallback = (heartRate?.sampleCount ?? 0) > 0;
      }
    }
    return Response.json(resolvedFromFallback
      ? { date: resolvedDate, heartRate, resolvedFromFallback: true }
      : { date: resolvedDate, heartRate });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/heart-rate");
  }
}
