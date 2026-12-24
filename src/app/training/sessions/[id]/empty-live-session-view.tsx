"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { MovementBarbellIcon } from "@/components/dashboard/dashboard-icons";
import { TrainingSubpageNav, WorkspaceModePill } from "../../training-icons";
import styles from "../../training.module.css";

/** A running free workout before its first exercise is added. */
export function EmptyLiveSessionView({
  title, hasLoggedSet, busy, error, uk, returnHref, pickerDialog, onAddExercise, onFinish, onCancel,
}: {
  title: string;
  hasLoggedSet: boolean;
  busy: boolean;
  error: string | null;
  uk: boolean;
  returnHref: string;
  /** The exercise picker while it is open; the page behind it does not react. */
  pickerDialog: ReactNode;
  onAddExercise: () => void;
  onFinish: () => void;
  onCancel: () => void;
}) {
  const covered = Boolean(pickerDialog);
  return (
    <main className={`${styles.page} ${styles.sessionDetailPage} ${styles.workoutShell}`}>
      <div inert={covered}><TrainingSubpageNav uk={uk} /></div>
      <header className={styles.unifiedHeader} inert={covered}>
        <div className={styles.headerTitleGroup}>
          <MovementBarbellIcon title={uk ? "Активне вільне тренування" : "Active free workout"} />
          <div className={styles.headerTitleBlock}>
            <div className={styles.liveBannerMeta}>
              <WorkspaceModePill mode="live" uk={uk} />
              <p className={styles.eyebrow}>{uk ? "Активне тренування" : "Active workout"}</p>
            </div>
            <h1>{title}</h1>
            <p className={styles.subpageSubtitle}>
              {uk ? "Додавайте вправи з каталогу — тренування збережеться автоматично." : "Add exercises from the catalog — the workout is saved automatically."}
            </p>
          </div>
        </div>
        <Link className={styles.headerSubtleLink} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
      </header>
      {error && <div className={styles.errorBanner} role="alert" inert={covered}>{error}</div>}
      <section className={styles.panel} inert={covered}>
        <div className={styles.panelBody}>
          <div className={styles.denseCardActions} inert={covered}>
            <button className={styles.liveSave} type="button" disabled={busy} onClick={onAddExercise}>
              {uk ? "Додати вправу" : "Add exercise"}
            </button>
            {hasLoggedSet && (
              <button className={styles.liveSecondary} type="button" disabled={busy} onClick={onFinish}>
                {uk ? "Завершити тренування" : "Finish workout"}
              </button>
            )}
            <button className={styles.editMenuDanger} type="button" disabled={busy} onClick={onCancel}>
              {uk ? "Скасувати тренування" : "Cancel workout"}
            </button>
          </div>
        </div>
      </section>
      {pickerDialog}
    </main>
  );
}
