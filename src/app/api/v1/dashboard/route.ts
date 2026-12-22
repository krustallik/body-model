import { validationResponse } from "@/modules/days/day.http";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { DashboardQuerySchema } from "@/modules/days/day.schema";
import type { DashboardDto } from "@/modules/days/dashboard.types";
import { SleepRepository } from "@/modules/health/sleep.repository";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { emptyTrainingDayFact } from "@/modules/days/training-day-fact-empty";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { localDemoDashboard } from "@/modules/demo/local-demo-data";
import { getSessionPrincipal } from "@/modules/auth/access";
import { maskDashboardForPreferences } from "@/modules/days/health-preferences-mask";
import { applyNutritionSourceToDays } from "@/modules/nutrition-source/nutrition-source.service";
import { diaryOnlyDailyMetric } from "@/modules/days/diary-only-day";
import { loadDistanceEstimateContext, withWalkingDistanceEstimate } from "@/modules/days/walking-distance-estimate";
import { resolveDashboardWalkingSpeedKmh } from "@/modules/days/dashboard-walking-speed";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { profileRepository } from "@/modules/profile/profile.repository";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const query = DashboardQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return validationResponse(query.error);

  const date = query.data.date ?? todayInCalendarTimeZone();
  if (isLocalDemoMode()) return Response.json({ ...localDemoDashboard(date), healthSyncPreferences: resolveHealthSyncPreferences(undefined) });
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const recentFrom = addCalendarDays(date, -6);

  try {
    const dailyMetricRepository = new DailyMetricRepository(principal.profileId);
    const sleepRepository = new SleepRepository(principal.profileId);
    const latestRestingHeartRate = dailyMetricRepository.latestRestingHeartRate;
    const [recentResult, lastSyncAt, restingHeartRate, sleep, settings] = await Promise.all([
      dailyMetricRepository.listWithTrainingFacts({ from: recentFrom, to: date, limit: 7, offset: 0, includeTrainingDays: true }),
      dailyMetricRepository.latestUpdatedAt(),
      latestRestingHeartRate
        ? latestRestingHeartRate.call(dailyMetricRepository)
        : Promise.resolve({ latestBpm: null, timestamp: null }),
      sleepRepository.latestCompleted(),
      profileRepository.getWalkingDistanceSettings(principal.profileId),
    ]);
    const healthSyncPreferences = settings.preferences;
    const recentDays = [...recentResult.days]
      .sort((left, right) => right.date.localeCompare(left.date))
      .slice(0, 7);
    const today = recentDays.find((day) => day.date === date) ?? null;
    const recentTrainingDays = recentResult.trainingDays;
    const todayTrainingDay = recentTrainingDays.find((fact) => fact.date === date)
      ?? emptyTrainingDayFact(date);
    const dashboard: DashboardDto = {
      today,
      todayTrainingDay,
      recentDays,
      recentTrainingDays,
      hasToday: today !== null,
      lastSync: { at: lastSyncAt, status: null },
      restingHeartRate,
      sleep,
    };
    const masked = maskDashboardForPreferences(dashboard, healthSyncPreferences);
    const estimate = await loadDistanceEstimateContext(dailyMetricRepository, settings, masked.recentDays.map(({ date }) => date));
    // Calorie-diary days can exist without a Health row; the window lets them
    // reach the dashboard instead of only dates that already have Health data.
    const nutritionDays = await applyNutritionSourceToDays(principal.profileId,
      masked.recentDays.map((day) => withWalkingDistanceEstimate(day, estimate)),
      { window: { from: recentFrom, to: date }, makeMissingDay: diaryOnlyDailyMetric });
    const selectedRecentDays = [...nutritionDays].sort((left, right) => right.date.localeCompare(left.date));
    const selectedToday = selectedRecentDays.find((day) => day.date === date) ?? null;
    const walkingSpeedEnabled = healthSyncPreferences.stepsTracking !== false
      && healthSyncPreferences.walkingSpeedSync !== false;
    let walkingSpeedFallbackKmh: number | null = null;
    if (walkingSpeedEnabled
      && (selectedToday?.averageWalkingSpeedKmh ?? null) === null
      && typeof dailyMetricRepository.walkingSpeedHistory === "function") {
      const speedContext = await dailyMetricRepository.walkingSpeedHistory(
        addCalendarDays(date, -30),
        addCalendarDays(date, -1),
      );
      walkingSpeedFallbackKmh = resolveDashboardWalkingSpeedKmh({
        date,
        todaySpeedKmh: null,
        history: speedContext.observations,
        earliestRecordedDate: speedContext.earliestRecordedDate,
      });
    }
    return Response.json({
      ...masked,
      today: selectedToday,
      recentDays: selectedRecentDays,
      ...(walkingSpeedFallbackKmh !== null ? { walkingSpeedFallbackKmh } : {}),
      healthSyncPreferences,
    });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
