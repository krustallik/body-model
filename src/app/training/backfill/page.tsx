import type { Metadata } from "next";
import { Suspense } from "react";
import { WatchStrengthGate } from "../watch-switched-off-notice";
import { BackfillClient } from "./backfill-client";

export const metadata: Metadata = {
  title: "Training history backfill · BodyCast",
  description: "Reconstruct historical Garmin strength workouts in the Training Diary.",
};

export default function TrainingBackfillPage() {
  return <Suspense fallback={<main aria-busy="true" />}><WatchStrengthGate><BackfillClient /></WatchStrengthGate></Suspense>;
}
