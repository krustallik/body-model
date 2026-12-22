import type { Metadata } from "next";
import { HistoryClient } from "./history-client";
import { isLocalDemoMode } from "@/modules/demo/local-demo-mode";
import { isCalendarDate } from "@/modules/days/day.schema";
import { HISTORY_MAX_PAGE } from "@/modules/days/history-pagination";

export const metadata: Metadata = {
  title: "Daily history · BodyCast",
  description: "View and manually manage daily BodyCast health metrics.",
};

type HistorySearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function HistoryPage({ searchParams }: { searchParams: HistorySearchParams }) {
  const params = await searchParams;
  const rangeValue = typeof params.range === "string" ? params.range : "30";
  const initialRange = rangeValue === "all" ? "all"
    : rangeValue === "7" ? 7
      : rangeValue === "90" ? 90
        : 30;
  const pageValue = typeof params.page === "string" && /^\d+$/.test(params.page)
    ? Number(params.page)
    : 1;
  const initialPage = Number.isSafeInteger(pageValue) && pageValue > 0 ? Math.min(pageValue, HISTORY_MAX_PAGE) : 1;
  const rawSignalDate = typeof params.signalDate === "string" ? params.signalDate : undefined;
  const initialSignalDate = rawSignalDate && isCalendarDate(rawSignalDate) ? rawSignalDate : undefined;
  return (
    <HistoryClient
      demoMode={isLocalDemoMode()}
      initialRange={initialRange}
      initialPage={initialPage}
      initialSignalDate={initialSignalDate}
    />
  );
}
