import type { Metadata } from "next";
import { Suspense } from "react";
import { ProgramViewClient } from "../../../program-view-client";

export const metadata: Metadata = {
  title: "View program · BodyCast",
  description: "View a strength training program. Editing is not available here.",
};

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function ViewProgramPage({ params }: PageProps) {
  const { id } = await params;
  const programId = Number(id);
  const validId = Number.isInteger(programId) && programId >= 1 ? programId : null;
  return (
    <Suspense fallback={<p role="status">Loading program…</p>}>
      <ProgramViewClient programId={validId} />
    </Suspense>
  );
}
