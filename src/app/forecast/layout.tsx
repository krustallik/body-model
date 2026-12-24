import type { ReactNode } from "react";
import { ModuleGate } from "@/components/module-gate";
import { requireSignedInPage } from "@/modules/auth/page-guard";

/** Nothing under this route renders for a visitor who has not signed in. */
export default async function ForecastLayout({ children }: { children: ReactNode }) {
  await requireSignedInPage();
  return <ModuleGate tab="forecast">{children}</ModuleGate>;
}
