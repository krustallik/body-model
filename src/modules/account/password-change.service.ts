import { reportInternalError } from "@/lib/http/internal-error";
import { revokeAllProfileApiKeys } from "@/modules/auth/api-keys";
import { notifyAboutSecurity } from "@/modules/auth/security-letter";
import { deleteAllCalorieAgentKeys } from "@/modules/calorie-diary/calorie-agent-keys";

/**
 * What follows a new password: the keys of the phone and the AI apps end when the person asked for it, and a letter goes
 * out. The password is already changed here, so a failure to end the keys is reported and answered as "false", not thrown.
 */
export async function finishPasswordChange(input: { email: string; profileId: number; revokeKeys: boolean }): Promise<boolean> {
  let keysRevoked = false;
  if (input.revokeKeys) {
    try {
      await revokeAllProfileApiKeys(input.profileId);
      await deleteAllCalorieAgentKeys(input.profileId);
      keysRevoked = true;
    } catch (error) {
      reportInternalError(error, "password change keys");
    }
  }
  await notifyAboutSecurity({ email: input.email }, { kind: "password-changed", keysRevoked });
  return keysRevoked;
}
