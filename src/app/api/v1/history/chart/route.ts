import { getLocalDemoDataset } from "@/modules/demo/local-demo-data";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { HistoryPageQuerySchema } from "@/modules/days/history-page.schema";
import { getSessionPrincipal } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { maskChartDayForPreferences } from "@/modules/days/health-preferences-mask";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { profileRepository } from "@/modules/profile/profile.repository";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const query = HistoryPageQuerySchema.safeParse({
    to: todayInCalendarTimeZone(),
    page: "1",
    ...Object.fromEntries(url.searchParams),
  });
  if (!query.success) return validationResponse(query.error);

  if (isLocalDemoMode()) {
    const dataset = getLocalDemoDataset(query.data.to);
    const daysByDate = new Map(dataset.days.map((day) => [day.date, day]));
    const trainingByDate = new Map(dataset.trainingDays.map((day) => [day.date, day]));
    const dates = [...new Set([...daysByDate.keys(), ...trainingByDate.keys()])]
      .filter((date) => (!query.data.from || date >= query.data.from) && date <= query.data.to)
      .sort((left, right) => left.localeCompare(right));
    return Response.json({ days: dates.map((date) => {
      const day = daysByDate.get(date);
      const training = trainingByDate.get(date);
      return {
        date,
        weightKg: day?.weightKg ?? null,
        bodyFatPercent: day?.bodyFatPercent ?? null,
        caloriesKcal: day?.caloriesKcal ?? null,
        proteinG: day?.proteinG ?? null,
        fatG: day?.fatG ?? null,
        carbsG: day?.carbsG ?? null,
        steps: day?.steps ?? null,
        walkingDistanceKm: day?.walkingDistanceKm ?? null,
        sleepMinutes: day?.sleepMinutes ?? null,
        restingHeartRateLatest: day?.restingHeartRate?.latestBpm ?? null,
        totalWorkoutMinutes: training?.durationMinutes ?? (day ? 0 : null),
        workoutEventCount: training?.eventCount ?? 0,
      };
    }), healthSyncPreferences: resolveHealthSyncPreferences(undefined) }, { headers: { "cache-control": "no-store" } });
  }

  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const [days, healthSyncPreferences] = await Promise.all([
      new DailyMetricRepository(principal.profileId).historyChart(query.data),
      profileRepository.getHealthSyncPreferences(principal.profileId),
    ]);
    return Response.json({
      days: days.map((day) => maskChartDayForPreferences(day, healthSyncPreferences)),
      healthSyncPreferences,
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
