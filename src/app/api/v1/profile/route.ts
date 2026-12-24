import { internalErrorResponse } from "@/lib/http/internal-error";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { profileRepository } from "@/modules/profile/profile.repository";
import { HealthSyncPreferencesPatchSchema, ProfileInputSchema } from "@/modules/profile/profile.schema";
import { isLocalDemoMode, localDemoReadOnlyResponse } from "@/modules/demo/local-demo-mode";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { trainingService } from "@/modules/training/training.service";
import { settleAllPendingMatchWaits } from "@/modules/training/watch-match-wait";
import { logEvent, errorKind } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return Response.json({ profile: null });
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ profile: await profileRepository.get(principal.profileId) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/profile");
  }
}

export async function PUT(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  if (!isTrustedOrigin(request)) return originRejected();
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = ProfileInputSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    return Response.json({ profile: await profileRepository.update(principal.profileId, parsed.data) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "PUT v1/profile");
  }
}

export async function PATCH(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  if (!isTrustedOrigin(request)) return originRejected();
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = HealthSyncPreferencesPatchSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const patch = parsed.data.healthSyncPreferences;
    if (patch.sleepPhases === true) {
      const current = await profileRepository.getHealthSyncPreferences(principal.profileId);
      if (!(patch.sleepDuration ?? current.sleepDuration)) {
        return Response.json({
          error: "validation_error",
          details: [{ path: ["healthSyncPreferences", "sleepPhases"], message: "Sleep phases need sleep duration to be on" }],
        }, { status: 400 });
      }
    }
    if (patch.restingHeartRate === true) {
      const current = await profileRepository.getHealthSyncPreferences(principal.profileId);
      if (!(patch.heartRate ?? current.heartRate)) {
        return Response.json({
          error: "validation_error",
          details: [{ path: ["healthSyncPreferences", "restingHeartRate"], message: "Resting heart rate needs heart rate to be on" }],
        }, { status: 400 });
      }
    }
    const profile = await profileRepository.patchHealthSyncPreferences(
      principal.profileId,
      parsed.data.healthSyncPreferences,
    );
    if (!profile) return Response.json({ error: "profile_not_found" }, { status: 404 });
    if (patch.watchForStrengthTraining === false || patch.trainingTracking === false || patch.healthSyncEnabled === false) {
      // Sessions already waiting for a watch stop waiting. A failure here must not undo the saved switch:
      // the 24-hour timeout still closes them.
      try {
        await settleAllPendingMatchWaits(trainingService, principal.profileId);
      } catch (error) {
        logEvent("warn", "watch_switch_settle_failed", { errorType: errorKind(error) });
      }
    }
    return Response.json({ profile }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "PATCH v1/profile");
  }
}
