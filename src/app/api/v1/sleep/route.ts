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
  const date = CalendarDateSchema.safeParse(new URL(request.url).searchParams.get("date"));
  if (isLocalDemoMode()) {
    if (!date.success) return validationResponse(date.error);
    return Response.json({ date: date.data, sleep: localDemoSleepForDate(date.data) });
  }
  // Authenticate before validating input so a visitor without a session learns nothing about the route.
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!date.success) return validationResponse(date.error);

  try {
    const [summary, healthSyncPreferences] = await Promise.all([
      new SleepRepository(principal.profileId).summaryForDate(date.data),
      profileRepository.getHealthSyncPreferences(principal.profileId),
    ]);
    return Response.json({ date: date.data, sleep: maskSleepSummary(summary, healthSyncPreferences) });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
