import { validationResponse } from "@/modules/days/day.http";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { CalendarDateSchema } from "@/modules/days/day.schema";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { localDemoHeartRateForDate } from "@/modules/demo/local-demo-data";
import { getSessionPrincipal } from "@/modules/auth/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const date = CalendarDateSchema.safeParse(new URL(request.url).searchParams.get("date"));
  if (isLocalDemoMode()) {
    if (!date.success) return validationResponse(date.error);
    return Response.json({ date: date.data, heartRate: localDemoHeartRateForDate(date.data) });
  }
  // Authenticate before validating input so a visitor without a session learns nothing about the route.
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!date.success) return validationResponse(date.error);

  try {
    const heartRate = await new DailyMetricRepository(principal.profileId).heartRateByDate(date.data);
    return Response.json({ date: date.data, heartRate });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
