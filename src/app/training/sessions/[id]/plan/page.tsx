import { Suspense } from "react";
import { SessionPlanEditorClient } from "./session-plan-editor-client";

export const dynamic = "force-dynamic";

export default async function SessionPlanEditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const sessionId = Number(id);
  return (
    <Suspense fallback={null}>
      <SessionPlanEditorClient sessionId={Number.isInteger(sessionId) && sessionId > 0 ? sessionId : 0} />
    </Suspense>
  );
}
