import type { Metadata } from "next";
import { CalorieDiaryClient } from "./diary-client";

export const metadata: Metadata = {
  title: "Calorie diary · BodyCast",
  description: "Track meals and nutrition for the selected day.",
};

export default function CalorieDiaryPage() {
  return <CalorieDiaryClient />;
}
