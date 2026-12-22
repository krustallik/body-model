import type { Metadata } from "next";
import { DashboardClient } from "./dashboard-client";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { isCalendarDate } from "@/modules/days/day.schema";

export const metadata: Metadata = {
  title: "Dashboard · BodyCast",
  description: "Today's health metrics, sync status, and recent BodyCast history.",
};

type DashboardSearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams?: DashboardSearchParams;
} = {}) {
  const params = searchParams ? await searchParams : {};
  const rawDate = Array.isArray(params.date) ? params.date[0] : params.date;
  const initialDate = rawDate && isCalendarDate(rawDate) ? rawDate : undefined;
  return <DashboardClient demoMode={isLocalDemoMode()} initialDate={initialDate} />;
}
