import { reportInternalError } from "@/lib/http/internal-error";
import { tryAcquireOperation } from "@/lib/operation-gate";
import { exportAccount } from "@/modules/account/account.service";
import { getAuthenticatedUser } from "@/modules/auth/access";

export const dynamic = "force-dynamic";

/** A file with all the data of the signed-in person. */
export async function GET(request: Request): Promise<Response> {
  const user = await getAuthenticatedUser(request.headers);
  if (!user || user.passwordChangeRequired) return Response.json({ error: "unauthorized" }, { status: 401 });
  const release = tryAcquireOperation(`account-export:${user.profileId}`);
  if (!release) return Response.json({ error: "operation_in_progress" }, { status: 429, headers: { "Retry-After": "5" } });

  const now = new Date();
  const parts = exportAccount(user, now);
  const encoder = new TextEncoder();
  let left = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await parts.next();
        if (left) return;
        if (!done) return controller.enqueue(encoder.encode(value));
        release();
        controller.close();
      } catch (error) {
        // The download breaks off, so the browser reports a failed file instead of keeping half of it.
        release();
        if (left) return;
        reportInternalError(error, "GET v1/account/export");
        controller.error(error);
      }
    },
    async cancel() {
      left = true;
      release();
      await parts.return(undefined);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="bodycast-${now.toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
