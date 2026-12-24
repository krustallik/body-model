"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  StrengthSessionSummaryDto,
} from "@/modules/training/training.types";
import { currentTrainingHref } from "./training-url-state";
import { TrainingPagination } from "./training-pagination";
import {
  handleTrainingPaginationNavigate,
  parseTrainingPage,
  trainingSearchParamHref,
  updateTrainingSearchParams,
  useTrainingSearchParam,
} from "./training-url-state";
import {
  formatDateTime,
  formatDurationMinutes,
  matchStatusBadgeTone,
  matchStatusLabel,
  trainingSessionTitle,
} from "./training-labels";
import { StopGarminWaitAction } from "@/components/training/stop-garmin-wait-action";
import styles from "./training.module.css";

const ATTENTION_PAGE_SIZE = 5;
function matchBadgeClass(status: StrengthSessionSummaryDto["matchStatus"]): string {
  switch (matchStatusBadgeTone(status)) {
    case "ok": return styles.badgeSuccess;
    case "warn": return styles.badgeWarning;
    case "info": return styles.badgeInfo;
    case "danger": return styles.badgeDanger;
    case "neutral": return styles.badgeNeutral;
    default: return styles.badgeMuted;
  }
}

function usePageUrl(key: string) {
  const { value, ready } = useTrainingSearchParam(key);
  const page = parseTrainingPage(value);

  const hrefForPage = useCallback((nextPage: number) => (
    trainingSearchParamHref(key, nextPage <= 1 ? null : String(nextPage))
  ), [key]);

  const pageFromUrlMatches = typeof window === "undefined"
    ? true
    : new URLSearchParams(window.location.search).get(key) === value;

  useEffect(() => {
    if (ready && value !== null && page === 1 && value !== "1") {
      updateTrainingSearchParams({ [key]: null }, true);
    }
  }, [key, page, ready, value]);

  return { page, value, ready, pageFromUrlMatches, hrefForPage };
}

export function TrainingAttentionPanel({
  uk,
  intlLocale,
  refreshVersion,
}: {
  uk: boolean;
  intlLocale: string;
  refreshVersion: number;
}) {
  const { page, value, ready, pageFromUrlMatches, hrefForPage } = usePageUrl("attentionPage");
  const returnHref = ready ? currentTrainingHref() : "/training";
  const [sessions, setSessions] = useState<StrengthSessionSummaryDto[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resolvingSessionId, setResolvingSessionId] = useState<number | null>(null);
  const sequenceRef = useRef(0);
  const requestKey = `${page}:${refreshVersion}`;
  const loading = loadedRequestKey !== requestKey;

  useEffect(() => {
    if (!ready || !pageFromUrlMatches || (value !== null && page === 1 && value !== "1")) return;
    const requestId = ++sequenceRef.current;
    const controller = new AbortController();
    let current = true;

    void (async () => {
      try {
        const response = await fetch(
          `/api/v1/training/sessions/match-attention?limit=${ATTENTION_PAGE_SIZE + 1}&offset=${(page - 1) * ATTENTION_PAGE_SIZE}`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити зіставлення." : "Could not load match attention.");
        const body = await response.json() as { sessions: StrengthSessionSummaryDto[]; totalCount?: number };
        if (!current || requestId !== sequenceRef.current) return;
        const count = body.totalCount ?? Math.max(0, (page - 1) * ATTENTION_PAGE_SIZE + body.sessions.length);
        const lastPage = Math.max(1, Math.ceil(count / ATTENTION_PAGE_SIZE));
        if (page > lastPage) {
          updateTrainingSearchParams({ attentionPage: lastPage === 1 ? null : String(lastPage) }, true);
          return;
        }
        setSessions(body.sessions.slice(0, ATTENTION_PAGE_SIZE));
        setTotalCount(count);
        setError(null);
        setLoadedRequestKey(requestKey);
      } catch (cause) {
        if (!current || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : (uk ? "Не вдалося завантажити зіставлення." : "Could not load match attention."));
        setLoadedRequestKey(requestKey);
      }
    })();

    return () => { current = false; controller.abort(); };
  }, [page, pageFromUrlMatches, ready, requestKey, uk, value]);

  const hasItems = sessions.length > 0;
  if (!hasItems && !loading && !error && page === 1) return null;
  if (!hasItems && loading && page === 1) return null;
  if (!hasItems && error && page === 1) return <p className={styles.errorBanner} role="alert">{error}</p>;
  return (
    <section className={`${styles.panel} ${hasItems ? styles.panelAttention : `${styles.panelCompact} ${styles.panelAttention}`}`} aria-label={uk ? "Увага до зіставлення" : "Match attention"} aria-busy={loading}>
      <div className={styles.panelHeader}>
        <div>
          <h2>{uk ? "Увага до зіставлення" : "Match attention"}</h2>
          <p>{uk ? "Неоднозначні або довго очікують Garmin" : "Ambiguous or long-pending Garmin links"}</p>
        </div>
      </div>
      <div className={styles.panelBody}>
        {error && <p className={styles.errorBanner} role="alert">{error}</p>}
        {hasItems ? (
          <>
            <div className={styles.list}>
              {sessions.map((session) => (
                <article className={styles.card} key={session.id}>
                  <div className={styles.cardTop}>
                    <div>
                      <strong>{trainingSessionTitle(session.programName, uk)}</strong>
                      <p className={styles.cardMeta}>
                        {formatDateTime(session.webStartedAt, intlLocale)}
                        {" · "}
                        {formatDurationMinutes(session.webStartedAt, session.webEndedAt, intlLocale, uk)}
                      </p>
                    </div>
                    <span className={matchBadgeClass(session.matchStatus)}>{matchStatusLabel(session.matchStatus, uk)}</span>
                  </div>
                  <Link className={styles.matchAttentionOpen} href={`/training/sessions/${session.id}?returnTo=${encodeURIComponent(returnHref)}`}>
                    {uk ? "Відкрити" : "Open"}
                  </Link>
                  {session.matchStatus === "PENDING" && <StopGarminWaitAction
                    sessionId={session.id}
                    uk={uk}
                    className={styles.matchAttentionAction}
                    disabled={resolvingSessionId !== null}
                    busy={resolvingSessionId === session.id}
                    onBusyChange={setResolvingSessionId}
                    onResolved={() => {
                      setSessions((current) => current.filter((item) => item.id !== session.id));
                      setTotalCount((current) => Math.max(0, current - 1));
                    }}
                  />}
                </article>
              ))}
            </div>
            {(totalCount > ATTENTION_PAGE_SIZE || page > 1) && (
              <TrainingPagination
                currentPage={page}
                totalPages={Math.max(1, Math.ceil(totalCount / ATTENTION_PAGE_SIZE))}
                hrefForPage={hrefForPage}
                label={uk ? "Сторінки зіставлення" : "Match attention pages"}
                onNavigate={handleTrainingPaginationNavigate}
                uk={uk}
              />
            )}
          </>
        ) : (
          <>
            <p className={styles.emptyCompact}>
              {loading
                ? (uk ? "Перевіряємо стан зіставлення…" : "Checking match status…")
                : page > 1
                  ? (uk ? "На цій сторінці записів немає." : "No items on this page.")
                  : (uk ? "Немає сесій, що потребують уваги." : "No sessions need attention.")}
            </p>
            {page > 1 && (
              <TrainingPagination
                currentPage={page}
                totalPages={Math.max(1, Math.ceil(totalCount / ATTENTION_PAGE_SIZE))}
                hrefForPage={hrefForPage}
                label={uk ? "Сторінки зіставлення" : "Match attention pages"}
                onNavigate={handleTrainingPaginationNavigate}
                uk={uk}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}
