import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { getAuthenticatedUser, type AuthenticatedUser } from "./access";

/**
 * Server-side gate for every signed-in page.
 *
 * The proxy only checks that a session cookie is present, which a forged value
 * satisfies. This validates the session against the database, so a page shell is
 * never rendered for a visitor who has not signed in or registered. A user who
 * still has to set a password is sent to /password-setup, matching the settings
 * pages.
 *
 * Call it from the layout (or page) of every route that is not part of the
 * sign-in or registration flow. tests/route-protection.test.ts fails when a page
 * is neither guarded this way nor on the explicit public list.
 *
 * The local demo mode is development and test only (see isLocalDemoMode), so it
 * cannot switch this gate off in production.
 */
export async function requireSignedInPage(): Promise<AuthenticatedUser | null> {
  if (isLocalDemoMode()) return null;
  const user = await getAuthenticatedUser(await headers());
  if (!user) redirect("/login");
  if (user.passwordChangeRequired) redirect("/password-setup");
  return user;
}
