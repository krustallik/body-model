import type { ReactNode } from "react";
import { requireSignedInPage } from "@/modules/auth/page-guard";
import styles from "./training.module.css";

/**
 * Scopes the training-only dark theme without affecting other routes, and keeps
 * every Training page behind a validated sign-in.
 */
export default async function TrainingLayout({ children }: { children: ReactNode }) {
  await requireSignedInPage();
  return <div className={styles.trainingScope}>{children}</div>;
}
