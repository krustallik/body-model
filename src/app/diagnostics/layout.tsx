import type { ReactNode } from "react";
import { ModuleGate } from "@/components/module-gate";
import { requireSignedInPage } from "@/modules/auth/page-guard";

/** Nothing under this route renders for a visitor who has not signed in. */
export default async function DiagnosticsLayout({ children }: { children: ReactNode }) {
  await requireSignedInPage();
  return <ModuleGate tab="diagnostics">{children}</ModuleGate>;
}
