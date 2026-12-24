import type { Metadata } from "next";
import { isCalendarDate } from "@/modules/browser-settings/versioned-settings";
import { CalorieDiaryClient } from "./diary-client";

export const metadata: Metadata = {
  title: "Calorie diary · BodyCast",
  description: "Track meals and nutrition for the selected day.",
};

/** `?date=2026-12-24` opens that day; anything else opens today. */
export default async function CalorieDiaryPage({ searchParams }: { searchParams: Promise<{ date?: string | string[] }> }) {
  const { date } = await searchParams;
  return <CalorieDiaryClient initialDate={typeof date === "string" && isCalendarDate(date) ? date : undefined} />;
}
