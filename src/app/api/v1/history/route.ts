import { getLocalDemoDataset } from "@/modules/demo/local-demo-data";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { HistoryPageQuerySchema } from "@/modules/days/history-page.schema";
import { historyDateKeyPage } from "@/modules/days/history-pagination";
import { getSessionPrincipal } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { maskDayForPreferences } from "@/modules/days/health-preferences-mask";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { profileRepository } from "@/modules/profile/profile.repository";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const rawQuery = Object.fromEntries(url.searchParams);
  const query = HistoryPageQuerySchema.safeParse({ to: todayInCalendarTimeZone(), ...rawQuery });
  if (!query.success) return validationResponse(query.error);

  if (isLocalDemoMode()) {
    const dataset = getLocalDemoDataset(query.data.to);
    const healthDateKeys = dataset.days
      .filter(({ date }) => (!query.data.from || date >= query.data.from) && date <= query.data.to)
      .map(({ date }) => date);
    const trainingDays = dataset.trainingDays.filter(({ date }) => (
      (!query.data.from || date >= query.data.from) && date <= query.data.to
    ));
    const page = historyDateKeyPage({
      healthDateKeys,
      trainingDateKeys: trainingDays.filter(({ eventCount }) => eventCount > 0).map(({ date }) => date),
      requestedPage: query.data.page,
    });
    const dateKeys = new Set(page.dateKeys);
    return Response.json({
      days: dataset.days.filter(({ date }) => dateKeys.has(date)),
      healthSyncPreferences: resolveHealthSyncPreferences(undefined),
      trainingDays: trainingDays.filter(({ date }) => dateKeys.has(date)),
      page: page.page,
      pageCount: page.pageCount,
      totalDateKeys: page.totalDateKeys,
      hasPrevious: page.hasPrevious,
      hasNext: page.hasNext,
    });
  }

  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });

  try {
    const [result, healthSyncPreferences] = await Promise.all([
      new DailyMetricRepository(principal.profileId).historyPage(query.data),
      profileRepository.getHealthSyncPreferences(principal.profileId),
    ]);
    return Response.json({
      ...result,
      days: result.days.map((day) => maskDayForPreferences(day, healthSyncPreferences)),
      healthSyncPreferences,
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
