import { internalErrorResponse } from "@/lib/http/internal-error";
import { DuplicateDayError } from "@/modules/days/day.errors";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { CreateDailyMetricSchema, DailyMetricListQuerySchema } from "@/modules/days/day.schema";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { isLocalDemoMode, localDemoReadOnlyResponse } from "@/modules/demo/local-demo-mode";
import { getLocalDemoDataset } from "@/modules/demo/local-demo-data";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { maskDayForPreferences } from "@/modules/days/health-preferences-mask";
import { applyNutritionSourceToDays } from "@/modules/nutrition-source/nutrition-source.service";
import { loadDistanceEstimateContext, withWalkingDistanceEstimate } from "@/modules/days/walking-distance-estimate";
import { profileRepository } from "@/modules/profile/profile.repository";

export const dynamic = "force-dynamic";

function defaultDateRange(): { from: string; to: string } {
  const to = todayInCalendarTimeZone();
  return { from: addCalendarDays(to, -29), to };
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const rawQuery = Object.fromEntries(url.searchParams);
  const query = DailyMetricListQuerySchema.safeParse(
    rawQuery.from || rawQuery.to ? rawQuery : { ...defaultDateRange(), ...rawQuery },
  );
  if (!query.success) return validationResponse(query.error);

  if (isLocalDemoMode()) {
    const { from, to, limit, offset, includeTrainingDays } = query.data;
    const daysInRange = getLocalDemoDataset(to ?? todayInCalendarTimeZone()).days.filter((day) => (
      (!from || day.date >= from) && (!to || day.date <= to)
    ));
    const days = daysInRange.slice(offset, offset + limit);
    const trainingDays = includeTrainingDays
      ? getLocalDemoDataset(to ?? todayInCalendarTimeZone()).trainingDays.filter((fact) => (
        (!from || fact.date >= from) && (!to || fact.date <= to)
      ))
      : [];
    return Response.json({ days, trainingDays, limit, offset });
  }
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });

  try {
    const dailyMetrics = new DailyMetricRepository(principal.profileId);
    const [{ days, trainingDays }, settings] = await Promise.all([
      dailyMetrics.listWithTrainingFacts(query.data),
      profileRepository.getWalkingDistanceSettings(principal.profileId),
    ]);
    const estimate = await loadDistanceEstimateContext(dailyMetrics, settings, days.map(({ date }) => date));
    return Response.json({
      days: await applyNutritionSourceToDays(principal.profileId,
        days.map((day) => withWalkingDistanceEstimate(maskDayForPreferences(day, settings.preferences), estimate))),
      trainingDays,
      limit: query.data.limit,
      offset: query.data.offset,
    });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/days");
  }
}

export async function POST(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  if (!isTrustedOrigin(request)) return originRejected();
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = CreateDailyMetricSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    return Response.json({ day: await new DailyMetricRepository(principal.profileId).create(parsed.data) }, { status: 201 });
  } catch (error) {
    if (error instanceof DuplicateDayError) {
      return Response.json({ error: "date_conflict" }, { status: 409 });
    }
    return internalErrorResponse(error, "POST v1/days");
  }
}
