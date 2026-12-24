"use client";

import { useEffect, useRef, useState } from "react";
import { formatElapsedTimer } from "@/modules/days/dashboard-presentation";
import { formatMetric } from "@/modules/days/metric-format";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Smoothly interpolates numeric dashboard readings on load or day switch.
 * Falls back to immediate rendering under reduced-motion or non-visual test environments.
 */
export function AnimatedMetricValue({
  value,
  intlLocale,
  prefix = "",
  suffix = "",
  maximumFractionDigits,
  durationMs = 340,
}: {
  value: number | null | undefined;
  intlLocale: string;
  prefix?: string;
  suffix?: string;
  maximumFractionDigits?: number;
  durationMs?: number;
}) {
  const numericValue = typeof value === "number" && Number.isFinite(value) ? value : null;
  const reduced = prefersReducedMotion();
  const [rendered, setRendered] = useState<number | null>(numericValue);
  const previousRef = useRef<number | null>(numericValue);

  useEffect(() => {
    if (reduced || numericValue === null) {
      previousRef.current = numericValue;
      return;
    }
    const previous = previousRef.current;
    const from = previous === null ? numericValue * 0.88 : previous;
    if (Math.abs(from - numericValue) < 1e-4) {
      previousRef.current = numericValue;
      return;
    }

    let rafId = 0;
    const startTime = performance.now();
    const isInteger = Number.isInteger(numericValue);

    const step = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const next = from + (numericValue - from) * easeOutCubic(progress);
      setRendered(progress >= 1 ? numericValue : isInteger ? Math.round(next) : Math.round(next * 10) / 10);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(step);
      } else {
        previousRef.current = numericValue;
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
      previousRef.current = numericValue;
    };
  }, [durationMs, numericValue, reduced]);

  const effective = reduced || numericValue === null ? numericValue : rendered ?? numericValue;
  const formatted = formatMetric(effective, intlLocale, maximumFractionDigits);
  return <>{prefix}{formatted}{effective === null ? "" : suffix}</>;
}

/**
 * Live ticking elapsed-duration readout for an active LIVE training session.
 */
export function LiveElapsedTimer({
  startedAt,
  uk,
  className,
}: {
  startedAt: string | null;
  uk: boolean;
  className?: string;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!startedAt) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  const formatted = formatElapsedTimer(startedAt, nowMs);
  if (!formatted) return null;
  return (
    <span
      className={className}
      title={uk ? `Час від початку активної сесії: ${formatted}` : `Elapsed time since active session started: ${formatted}`}
      aria-label={uk ? `Тривалість сесії ${formatted}` : `Session elapsed ${formatted}`}
    >
      {formatted}
    </span>
  );
}
