import { isAPIError } from "better-auth/api";
import { auth } from "@/lib/auth";

/** Asks a signed-in person for the password again, before something an open browser alone must not give away. */
export async function isAccountPassword(headers: Headers, password: string): Promise<boolean> {
  try {
    await auth.api.verifyPassword({ headers, body: { password } });
    return true;
  } catch (error) {
    if (isAPIError(error)) return false;
    throw error;
  }
}
