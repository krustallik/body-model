"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import type { StrengthSessionDto, TrainingProgramSummaryDto } from "@/modules/training/training.types";
import { readApiError } from "../training-labels";
import styles from "../training.module.css";

function validDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function ManualRetrospectiveClient() {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const search = useSearchParams();
  const entryMode = search.get("mode");
  const [date, setDate] = useState(search.get("date") ?? "");
  const [programs, setPrograms] = useState<TrainingProgramSummaryDto[]>([]);
  const [programId, setProgramId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const request = ++requestId.current;
    let active = true;
    void fetch("/api/v1/training/programs", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити програми." : "Could not load programs.");
        return await response.json() as { programs: TrainingProgramSummaryDto[] };
      })
      .then((body) => {
        if (!active || request !== requestId.current) return;
        const available = body.programs.filter((program) => program.archivedAt === null && program.currentVersionId !== null);
        setPrograms(available);
        if (entryMode === "program" && available[0]) setProgramId(String(available[0].id));
        if (entryMode === "program" && available.length === 0) {
          setError(uk ? "Немає активної програми. Поверніться й оберіть запис без програми." : "No active program is available. Go back and choose a no-program entry.");
        }
      })
      .catch((cause) => {
        if (active && request === requestId.current) setError(cause instanceof Error ? cause.message : "Request failed");
      })
      .finally(() => { if (active && request === requestId.current) setLoading(false); });
    return () => { active = false; requestId.current += 1; };
  }, [entryMode, uk]);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validDate(date)) {
      setError(uk ? "Введіть коректну календарну дату." : "Enter a valid calendar date.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/training/sessions/manual-retrospective", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ programId: programId === "" ? null : Number(programId), trainingLocalDate: date }),
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      router.push(`/training/sessions/${body.session.id}/edit?returnTo=${encodeURIComponent("/history")}`);
    } catch {
      setError(uk ? "Не вдалося створити запис." : "Could not create the entry.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.navRow}><strong>BodyCast</strong><AppNav active="training" /></div>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Ретроспективний запис" : "Retrospective entry"}</p>
          <h1>{uk ? "Записати тренування" : "Record a training session"}</h1>
          <p className={styles.intro}>{uk
            ? "Вкажіть день тренування. Час, тривалість і активна енергія залишаться невідомими, якщо їх не записано окремо."
            : "Choose the training day. Time, duration, and active energy remain unknown unless recorded separately."}</p>
        </div>
      </header>
      <form className={styles.panel} onSubmit={create}>
        <label className={styles.field}>
          <span>{uk ? "Дата тренування" : "Training date"}</span>
          <input type="date" required value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className={styles.field}>
          <span>{uk ? "Програма (необов’язково)" : "Program (optional)"}</span>
          <select value={programId} onChange={(event) => setProgramId(event.target.value)} disabled={loading}>
            <option value="">{uk ? "Без програми" : "Without a program"}</option>
            {programs.map((program) => <option value={program.id} key={program.id}>{program.name}</option>)}
          </select>
        </label>
        {programId === "" && <p className={styles.intro}>{uk
          ? "Сесія почнеться без вправ. Додайте їх у наступному кроці."
          : "The session starts without exercises. Add them in the next step."}</p>}
        {error && <p className={styles.errorBanner} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <Link className={styles.secondaryButton} href="/history">{uk ? "Скасувати" : "Cancel"}</Link>
          <button className={styles.primaryButton} type="submit" disabled={saving || loading || (entryMode === "program" && programs.length === 0)}>
            {saving ? (uk ? "Створення…" : "Creating…") : (uk ? "Продовжити" : "Continue")}
          </button>
        </div>
      </form>
    </main>
  );
}
