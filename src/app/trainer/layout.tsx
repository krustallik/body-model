import type { ReactNode } from "react";
import { requireSignedInPage } from "@/modules/auth/page-guard";

/** Nothing under this route renders for a visitor who has not signed in. Each read checks the connection itself. */
export default async function TrainerLayout({ children }: { children: ReactNode }) {
  await requireSignedInPage();
  return children;
}
