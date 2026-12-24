import type { Metadata } from "next";
import { TrainerClient } from "./trainer-client";

export const metadata: Metadata = {
  title: "Trainees · BodyCast",
  description: "The training and nutrition of the people who agreed to share them with their trainer.",
};

export default function TrainerPage() {
  return <TrainerClient />;
}
