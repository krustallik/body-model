import { internalErrorResponse } from "@/lib/http/internal-error";
import { z } from "zod";
import { getSessionPrincipal } from "@/modules/auth/access";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { localDemoBodyMapStatsV2 } from "@/modules/demo/local-demo-body-map";
import {
  readBodyMapStatsV2,
  readBodyMapTrainingAnalyticsV1,
} from "@/modules/training/body-map-training-analytics.repository";
import {
  bodyMapAnalyticsWeeksForMonthsV1,
  type BodyMapAnalyticsMonthsV1,
} from "@/modules/training/body-map-training-analytics-v1";
import type { BodyMapPeriodV2 } from "@/modules/training/body-map-stats-v2";

export const dynamic = "force-dynamic";

const WeeksSchema = z.enum(["4", "8", "12", "24"]);
const MonthsSchema = z.enum(["1", "2", "3", "6"]);
const PeriodSchema = z.enum(["1m", "2m", "3m", "6m", "all"]);
const NO_STORE = { "cache-control": "private, no-store" };

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const requestedPeriod = params.get("period");
  if (isLocalDemoMode() && requestedPeriod !== null) {
    const parsedPeriod = PeriodSchema.safeParse(requestedPeriod);
    if (!parsedPeriod.success) return Response.json({ error: "invalid_period" }, { status: 400, headers: NO_STORE });
    return Response.json({ stats: localDemoBodyMapStatsV2(parsedPeriod.data as BodyMapPeriodV2, new Date()) }, { headers: NO_STORE });
  }
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  if (requestedPeriod !== null) {
    const parsedPeriod = PeriodSchema.safeParse(requestedPeriod);
    if (!parsedPeriod.success) return Response.json({ error: "invalid_period" }, { status: 400, headers: NO_STORE });
    try {
      const stats = await readBodyMapStatsV2(
        principal.profileId,
        parsedPeriod.data as BodyMapPeriodV2,
        new Date(),
      );
      return Response.json({ stats }, { headers: NO_STORE });
    } catch (error) {
      return internalErrorResponse(error, "GET v1/training/body-map/analytics", NO_STORE);
    }
  }
  const requestedMonths = params.get("months");
  const parsedMonths = requestedMonths === null ? null : MonthsSchema.safeParse(requestedMonths);
  if (parsedMonths && !parsedMonths.success) return Response.json({ error: "invalid_months" }, { status: 400, headers: NO_STORE });
  const parsedWeeks = requestedMonths === null
    ? WeeksSchema.safeParse(params.get("weeks") ?? "4")
    : null;
  if (parsedWeeks && !parsedWeeks.success) return Response.json({ error: "invalid_weeks" }, { status: 400, headers: NO_STORE });
  try {
    const months = parsedMonths?.success ? Number(parsedMonths.data) as BodyMapAnalyticsMonthsV1 : undefined;
    const weeks = months === undefined
      ? Number(parsedWeeks?.success ? parsedWeeks.data : "4") as 4 | 8 | 12 | 24
      : bodyMapAnalyticsWeeksForMonthsV1(months);
    const analytics = await readBodyMapTrainingAnalyticsV1(
      principal.profileId,
      weeks,
      new Date(),
      months,
    );
    return Response.json({ analytics }, { headers: NO_STORE });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/training/body-map/analytics", NO_STORE);
  }
}
