import { prisma } from "@/lib/db/prisma";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";

const CLEANUP_INTERVAL_MS = 6 * 60 * 60_000;

/** An expired session cannot sign anyone in, but its row still holds the IP address and the browser name. */
export async function deleteExpiredSessions(now = new Date()): Promise<number> {
  return (await prisma.session.deleteMany({ where: { expiresAt: { lt: now } } })).count;
}

export function startExpiredSessionCleanup(): void {
  const run = () => void deleteExpiredSessions()
    .catch((error: unknown) => logEvent("warn", "expired_session_cleanup_failed", errorDiagnosticFields(error)));
  run();
  setInterval(run, CLEANUP_INTERVAL_MS).unref?.();
}
