import type { Metadata } from "next";
import { TraineeClient } from "./trainee-client";

export const metadata: Metadata = {
  title: "Trainee · BodyCast",
  description: "Read-only training and nutrition of one trainee.",
};

export default async function TraineePage({ params, searchParams }: {
  params: Promise<{ linkId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const [{ linkId }, { tab }] = await Promise.all([params, searchParams]);
  return <TraineeClient linkId={linkId} tab={tab === "nutrition" ? "nutrition" : "training"} />;
}
