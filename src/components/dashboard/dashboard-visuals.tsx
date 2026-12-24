"use client";

import { memo, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type {
  DashboardMacroSplit,
  DashboardSleepVisual,
  DashboardSparklineSummary,
} from "@/modules/days/dashboard-presentation";
import type { NutritionTargets } from "@/modules/calorie-diary/nutrition-goals";
import { formatCalendarDay, formatDurationMinutes, formatMetric, formatWithUnit, unitLabel } from "@/modules/days/metric-format";
import styles from "./dashboard-visuals.module.css";

function shortDayLabel(date: string, intlLocale: string): string {
  return formatCalendarDay(date, intlLocale, "short");
}

function dayDelta(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso}T00:00:00.000Z`);
  const toMs = Date.parse(`${toIso}T00:00:00.000Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  return Math.round((toMs - fromMs) / 86_400_000);
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The element's width in pixels, so a drawing can use one unit per pixel. */
function useDrawingWidth(initial: number): [RefObject<SVGSVGElement | null>, number] {
  const ref = useRef<SVGSVGElement | null>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Interactive 7-day SVG sparkline inside a dashboard metric card.
 * - Selected day stays centered when possible (clamped at today).
 * - Missing days keep their calendar spacing with no dot and are unclickable, while the line bridges directly across gaps.
 * - Sliding left/right animates the curve smoothly in the opposite visual direction.
 */
export const MetricSparkline = memo(function MetricSparkline({
  summary,
  selectedDate,
  accentColor,
  unit,
  intlLocale,
  uk,
  label,
  seriesTitle,
  onSelectDate,
}: {
  summary: DashboardSparklineSummary;
  selectedDate: string;
  accentColor: string;
  unit: string;
  intlLocale: string;
  uk: boolean;
  label: string;
  seriesTitle?: string;
  onSelectDate: (date: string) => void;
}) {
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const trackRef = useRef<SVGGElement | null>(null);
  const windowEnd = summary.points[summary.points.length - 1]?.date ?? null;
  const windowStart = summary.points[0]?.date ?? null;
  // The middle label names the middle of the window: near today the selected day sits on the right edge,
  // and repeating it in the middle would print the same date twice.
  const windowMiddle = summary.points[Math.floor(summary.points.length / 2)]?.date ?? null;
  const prevWindowEndRef = useRef<string | null>(windowEnd);
  const slotCount = Math.max(2, summary.points.length);

  // Drawn at the real width of the card: a fixed drawing would sit in the middle, away from the dates below it.
  const [svgRef, width] = useDrawingWidth(220);
  const height = 46;
  const padX = 14;
  const padY = 7;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const stepX = innerW / Math.max(1, slotCount - 1);

  useLayoutEffect(() => {
    const prevEnd = prevWindowEndRef.current;
    prevWindowEndRef.current = windowEnd;
    if (!prevEnd || !windowEnd || prevEnd === windowEnd) return;
    if (prefersReducedMotion()) return;
    const node = trackRef.current;
    if (!node || typeof node.animate !== "function") return;
    const diff = dayDelta(prevEnd, windowEnd);
    if (diff === 0) return;
    // Moving 1 day left (diff = -1) shifts existing points right by +stepX, so animate from -stepX -> 0.
    // Moving 1 day right (diff = +1) shifts existing points left by -stepX, so animate from +stepX -> 0.
    const clampedDiff = Math.max(-2, Math.min(2, diff));
    const stepPct = (stepX / width) * 100;
    const fromPct = clampedDiff * stepPct;
    const animation = node.animate(
      [
        { transform: `translateX(${fromPct.toFixed(3)}%)` },
        { transform: "translateX(0%)" },
      ],
      {
        duration: 320,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
    );
    return () => animation.cancel();
  }, [stepX, width, windowEnd]);

  const isEmpty = summary.nonNullCount === 0;

  // Keep Y-scale anchored to the visible 7-day values so off-screen buffer days don't distort visible contrast.
  const visibleNumericValues = summary.points
    .map((point) => point.value)
    .filter((value): value is number => value !== null);
  const minVal = visibleNumericValues.length > 0 ? Math.min(...visibleNumericValues) : 0;
  const maxVal = visibleNumericValues.length > 0 ? Math.max(...visibleNumericValues) : 1;
  const range = maxVal - minVal;

  const yForValue = (value: number): number => {
    if (range < 1e-6) return padY + innerH / 2;
    const rawY = padY + innerH - ((value - minVal) / range) * innerH;
    // Gently clamp overscan points so extreme off-screen outliers don't shoot way outside the viewport.
    return Math.max(2, Math.min(height - 2, rawY));
  };

  const timelinePoints = summary.extendedPoints && summary.extendedPoints.length > 0
    ? summary.extendedPoints
    : summary.points.map((point, index) => ({ ...point, slotIndex: index, inWindow: true }));

  const coords = timelinePoints.map((point) => {
    const x = summary.points.length <= 1
      ? width / 2
      : padX + point.slotIndex * stepX;
    const y = point.value === null ? null : yForValue(point.value);
    return { ...point, x, y };
  });

  // Connect all days with real values (including hidden left/right buffer days) so missing days bridge seamlessly
  // and incoming days emerge smoothly from behind the soft edge fade mask.
  const validCoords = coords.filter(
    (coord): coord is { date: string; value: number; slotIndex: number; inWindow: boolean; x: number; y: number } =>
      coord.y !== null && coord.value !== null,
  );
  const polylinePoints = validCoords.length >= 2
    ? validCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ")
    : "";
  const areaPath = validCoords.length >= 2
    ? `M ${validCoords[0]!.x.toFixed(1)} ${height - padY + 2} `
      + validCoords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ")
      + ` L ${validCoords[validCoords.length - 1]!.x.toFixed(1)} ${height - padY + 2} Z`
    : "";

  const selectedCoord = coords.find((coord) => coord.inWindow && coord.date === selectedDate) ?? null;
  const activePoint = hoveredDate
    ? coords.find((point) => point.inWindow && point.date === hoveredDate) ?? null
    : null;

  const reading = (value: number | null) => formatWithUnit(value, unit, intlLocale, uk);
  const delta = summary.deltaFromAverage;
  const deltaPrefix = delta !== null && delta > 0 ? "+" : "";
  const safeId = label.replace(/[^a-z0-9]/gi, "").toLowerCase() || "metric";
  const gradientId = `spark-grad-${safeId}`;
  const fadeGradId = `spark-fade-${safeId}`;
  const maskId = `spark-mask-${safeId}`;

  return (
    <div
      className={styles.collapsibleSlot}
      data-collapsed={isEmpty ? "true" : undefined}
      aria-hidden={isEmpty || undefined}
    >
      <div className={styles.collapsibleInner}>
        <div
          className={styles.sparklineWrap}
          style={{ ["--spark-accent" as string]: accentColor }}
          onMouseLeave={() => setHoveredDate(null)}
        >
      <div className={styles.sparklineHeader}>
        {activePoint ? (
          <span className={styles.sparklineReadout}>
            {shortDayLabel(activePoint.date, intlLocale)} ·{" "}
            <strong>
              {activePoint.value === null
                ? (uk ? "немає" : "no data")
                : reading(activePoint.value)}
            </strong>
          </span>
        ) : (
          <span
            className={styles.sparklineCaption}
            title={uk
              ? `Середнє значення «${label}» за ${summary.nonNullCount} дн. із даними у 7-денному вікні`
              : `Mean ${label.toLowerCase()} across ${summary.nonNullCount} recorded days in this 7-day window`}
          >
            {seriesTitle ? `${seriesTitle} · ` : ""}
            {uk ? "7д сер." : "7d avg"}{" "}
            <strong>
              {reading(summary.average)}
            </strong>
          </span>
        )}
        {!activePoint && delta !== null && (
          <span
            className={styles.deltaPill}
            data-direction={delta > 0 ? "up" : delta < 0 ? "down" : "flat"}
            title={uk
              ? `Різниця між вибраним днем і 7-денним середнім (${deltaPrefix}${reading(delta)})`
              : `Difference between the selected day and the 7-day average (${deltaPrefix}${reading(delta)})`}
          >
            {deltaPrefix}
            {reading(delta)}
          </span>
        )}
      </div>

      <svg
        ref={svgRef}
        className={styles.sparklineSvg}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={uk ? `Тренд за 7 днів: ${label}` : `7-day trend: ${label}`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accentColor} stopOpacity="0.28" />
            <stop offset="100%" stopColor={accentColor} stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id={fadeGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="black" />
            <stop offset="5%" stopColor="white" />
            <stop offset="95%" stopColor="white" />
            <stop offset="100%" stopColor="black" />
          </linearGradient>
          <mask id={maskId}>
            <rect x="0" y="0" width={width} height={height} fill={`url(#${fadeGradId})`} />
          </mask>
        </defs>
        <g mask={`url(#${maskId})`}>
          <g ref={trackRef} className={styles.sparklineTrack}>
            {selectedCoord && (
              <line
                className={styles.selectedGuide}
                x1={selectedCoord.x}
                y1={2}
                x2={selectedCoord.x}
                y2={height - 2}
                stroke={accentColor}
                strokeWidth="1"
                strokeDasharray="2 2.5"
                opacity="0.38"
              />
            )}
            {areaPath && <path className={styles.sparklineArea} d={areaPath} fill={`url(#${gradientId})`} />}
            {polylinePoints && (
              <polyline
                className={styles.sparklinePath}
                fill="none"
                stroke={accentColor}
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={polylinePoints}
              />
            )}
            {validCoords.map((point) => {
              if (!point.inWindow) {
                return (
                  <circle
                    key={`overscan-${point.date}`}
                    cx={point.x}
                    cy={point.y}
                    r={2.1}
                    fill="var(--surface-1)"
                    stroke={accentColor}
                    strokeWidth="1.6"
                    pointerEvents="none"
                  />
                );
              }
              const isSelected = point.date === selectedDate;
              const isHovered = point.date === hoveredDate;
              return (
                <g
                  key={point.date}
                  className={styles.sparklinePointGroup}
                  role="button"
                  tabIndex={0}
                  aria-label={`${shortDayLabel(point.date, intlLocale)}: ${reading(point.value)}`}
                  onMouseEnter={() => setHoveredDate(point.date)}
                  onFocus={() => setHoveredDate(point.date)}
                  onBlur={() => setHoveredDate(null)}
                  onClick={() => onSelectDate(point.date)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelectDate(point.date);
                    }
                  }}
                >
                  <title>
                    {uk
                      ? `${formatCalendarDay(point.date, intlLocale)}: ${reading(point.value)}. Натисніть, щоб відкрити цей день`
                      : `${formatCalendarDay(point.date, intlLocale)}: ${reading(point.value)}. Click to open this day`}
                  </title>
                  <circle cx={point.x} cy={point.y} r="10" fill="transparent" />
                  {(isSelected || isHovered) && (
                    <circle
                      className={styles.sparklineHalo}
                      cx={point.x}
                      cy={point.y}
                      r={isSelected ? 5.8 : 4.8}
                      fill={accentColor}
                      fillOpacity="0.26"
                    />
                  )}
                  <circle
                    className={styles.sparklineDot}
                    cx={point.x}
                    cy={point.y}
                    r={isSelected ? 3.3 : isHovered ? 2.8 : 2.1}
                    fill={isSelected || isHovered ? accentColor : "var(--surface-1)"}
                    stroke={accentColor}
                    strokeWidth="1.6"
                  />
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      {windowStart && windowEnd && windowStart !== windowEnd && (
        <div className={styles.sparklineAxis} aria-hidden="true">
          {[windowStart, windowMiddle, windowEnd].map((date, index) => (
            <span key={index} className={date === selectedDate ? styles.sparklineAxisSelected : undefined}>
              {date === null ? "" : shortDayLabel(date, intlLocale)}
            </span>
          ))}
        </div>
      )}
        </div>
      </div>
    </div>
  );
});

/**
 * Calorie goal progress bar + 3-color macro ratio bar inside the Nutrition card.
 * Keeps a stable layout footprint when switching between days with and without calories/macros
 * so the Nutrition card smoothly animates bars to 0% instead of jumping vertically.
 */
export const NutritionProgressStrip = memo(function NutritionProgressStrip({
  caloriesKcal,
  targets,
  macroSplit,
  intlLocale,
  uk,
}: {
  caloriesKcal: number | null;
  targets: NutritionTargets | null;
  macroSplit: DashboardMacroSplit | null;
  intlLocale: string;
  uk: boolean;
}) {
  const calorieGoal = targets?.calorieKcal ?? null;
  const hasGoalConfigured = calorieGoal !== null && calorieGoal > 0;
  const hasCaloriesToday = hasGoalConfigured && caloriesKcal !== null;
  const hasActiveValues = hasCaloriesToday || macroSplit !== null;

  const pctRaw = hasCaloriesToday ? Math.round((caloriesKcal / calorieGoal) * 100) : 0;
  const pctWidth = Math.min(100, Math.max(0, pctRaw));
  const diff = hasCaloriesToday ? Math.round(calorieGoal - caloriesKcal) : 0;
  const overGoal = hasCaloriesToday && diff < 0;

  return (
    <div
      className={styles.nutritionStrip}
      data-empty={!hasActiveValues ? "true" : undefined}
      data-testid={hasActiveValues ? "dashboard-nutrition-visual" : undefined}
    >
      <div
        className={styles.collapsibleSlot}
        data-collapsed={!hasGoalConfigured ? "true" : undefined}
        aria-hidden={!hasGoalConfigured || undefined}
      >
        <div className={styles.collapsibleInner}>
          {hasGoalConfigured && (
            <div
              className={styles.goalBlock}
              title={hasCaloriesToday
                ? (uk
                  ? `Спожито ${formatMetric(Math.round(caloriesKcal), intlLocale)} із ${formatMetric(Math.round(calorieGoal), intlLocale)} ${unitLabel("kcal", uk)} (${pctRaw}% денної цілі)`
                  : `Consumed ${formatMetric(Math.round(caloriesKcal), intlLocale)} of ${formatMetric(Math.round(calorieGoal), intlLocale)} ${unitLabel("kcal", uk)} (${pctRaw}% of daily goal)`)
                : (uk
                  ? `Денна ціль: ${formatMetric(Math.round(calorieGoal), intlLocale)} ${unitLabel("kcal", uk)} · за вибраний день записів немає`
                  : `Daily goal: ${formatMetric(Math.round(calorieGoal), intlLocale)} ${unitLabel("kcal", uk)} · no entries on this day`)}
            >
              <div className={styles.goalHeader}>
                <span>
                  {uk ? "Ціль" : "Goal"} · {formatMetric(Math.round(calorieGoal), intlLocale)} {unitLabel("kcal", uk)}
                </span>
                <strong data-over={overGoal ? "true" : undefined}>
                  {hasCaloriesToday ? (
                    <>
                      {pctRaw}% ·{" "}
                      {overGoal
                        ? (uk ? `+${formatMetric(Math.abs(diff), intlLocale)} понад` : `+${formatMetric(Math.abs(diff), intlLocale)} over`)
                        : (uk ? `ще ${formatMetric(diff, intlLocale)}` : `${formatMetric(diff, intlLocale)} left`)}
                    </>
                  ) : "—"}
                </strong>
              </div>
              <div className={styles.progressTrack} aria-hidden="true">
                <div
                  className={styles.progressFill}
                  data-over={overGoal ? "true" : undefined}
                  style={{ width: `${pctWidth}%` }}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className={styles.macroBlock}>
        <div
          className={styles.macroBar}
          role="img"
          title={macroSplit
            ? (uk
              ? `Калорійний розподіл макронутрієнтів (4/9/4 ккал/г): білки ${macroSplit.proteinPct}%, жири ${macroSplit.fatPct}%, вуглеводи ${macroSplit.carbsPct}%`
              : `Caloric macro split (4/9/4 kcal/g): protein ${macroSplit.proteinPct}%, fat ${macroSplit.fatPct}%, carbs ${macroSplit.carbsPct}%`)
            : (uk ? "Немає даних про БЖВ за вибраний день" : "No macro data for this day")}
          aria-label={macroSplit
            ? (uk
              ? `Розподіл БЖВ: білки ${macroSplit.proteinPct}%, жири ${macroSplit.fatPct}%, вуглеводи ${macroSplit.carbsPct}%`
              : `Macro split: protein ${macroSplit.proteinPct}%, fat ${macroSplit.fatPct}%, carbs ${macroSplit.carbsPct}%`)
            : (uk ? "Розподіл БЖВ: немає даних" : "Macro split: no data")}
        >
          <span
            className={styles.macroProtein}
            style={{ width: `${macroSplit?.proteinPct ?? 0}%` }}
            title={macroSplit ? (uk ? `Білки: ${macroSplit.proteinPct}% калорійності БЖВ` : `Protein: ${macroSplit.proteinPct}% of macro calories`) : undefined}
          />
          <span
            className={styles.macroFat}
            style={{ width: `${macroSplit?.fatPct ?? 0}%` }}
            title={macroSplit ? (uk ? `Жири: ${macroSplit.fatPct}% калорійності БЖВ` : `Fat: ${macroSplit.fatPct}% of macro calories`) : undefined}
          />
          <span
            className={styles.macroCarbs}
            style={{ width: `${macroSplit?.carbsPct ?? 0}%` }}
            title={macroSplit ? (uk ? `Вуглеводи: ${macroSplit.carbsPct}% калорійності БЖВ` : `Carbs: ${macroSplit.carbsPct}% of macro calories`) : undefined}
          />
        </div>
        <div className={styles.macroLegend}>
          <span title={macroSplit ? (uk ? `Частка білків (4 ккал/г): ${macroSplit.proteinPct}%` : `Protein share (4 kcal/g): ${macroSplit.proteinPct}%`) : undefined}>
            <i className={styles.dotProtein} />{uk ? "Б" : "P"} {macroSplit ? `${macroSplit.proteinPct}%` : "—"}
          </span>
          <span title={macroSplit ? (uk ? `Частка жирів (9 ккал/г): ${macroSplit.fatPct}%` : `Fat share (9 kcal/g): ${macroSplit.fatPct}%`) : undefined}>
            <i className={styles.dotFat} />{uk ? "Ж" : "F"} {macroSplit ? `${macroSplit.fatPct}%` : "—"}
          </span>
          <span title={macroSplit ? (uk ? `Частка вуглеводів (4 ккал/г): ${macroSplit.carbsPct}%` : `Carbs share (4 kcal/g): ${macroSplit.carbsPct}%`) : undefined}>
            <i className={styles.dotCarbs} />{uk ? "В" : "C"} {macroSplit ? `${macroSplit.carbsPct}%` : "—"}
          </span>
        </div>
      </div>
    </div>
  );
});

/**
 * Proportional horizontal bar of sleep phases with hover/focus readout.
 */
export const SleepPhasesBar = memo(function SleepPhasesBar({
  visual,
  uk,
}: {
  visual: DashboardSleepVisual;
  uk: boolean;
}) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  if (visual.segments.length === 0) return null;

  const sleepLocale = uk ? "uk" : "en";
  const labelFor = (key: "deep" | "rem" | "light" | "awake") => {
    if (key === "deep") return uk ? "Глибокий" : "Deep";
    if (key === "rem") return uk ? "Швидкий (REM)" : "REM";
    if (key === "light") return uk ? "Легкий" : "Light";
    return uk ? "Без сну" : "Awake";
  };

  const detailFor = (key: "deep" | "rem" | "light" | "awake") => {
    if (key === "deep") return uk ? "фізичне відновлення та ріст тканин" : "physical recovery and restoration";
    if (key === "rem") return uk ? "відновлення нервової системи та пам’яті" : "cognitive and nervous system recovery";
    if (key === "light") return uk ? "базовий поверхневий сон" : "core light sleep";
    return uk ? "періоди пробуджень протягом ночі" : "awake periods during the night";
  };

  const activeSegment = activeKey
    ? visual.segments.find((segment) => segment.key === activeKey) ?? null
    : null;

  return (
    <div
      className={styles.sleepBarWrap}
      data-testid="dashboard-sleep-bar"
      onMouseLeave={() => setActiveKey(null)}
    >
      <div className={styles.sleepBarHeader}>
        <span className={styles.sleepBarReadout}>
          {activeSegment
            ? `${labelFor(activeSegment.key)} · ${formatDurationMinutes(activeSegment.minutes, sleepLocale)} (${Math.round(activeSegment.percent)}%)`
            : (uk ? "Структура сну · натисніть на фазу" : "Sleep stages · press a stage")}
        </span>
      </div>
      <div className={styles.sleepTrack} role="group" aria-label={uk ? "Шкала фаз сну" : "Sleep stages bar"}>
        {visual.segments.map((segment) => (
          <button
            key={segment.key}
            type="button"
            className={styles.sleepSegment}
            data-phase={segment.key}
            data-active={activeKey === segment.key ? "true" : undefined}
            style={{ width: `${segment.percent}%` }}
            title={`${labelFor(segment.key)} (${detailFor(segment.key)}): ${formatDurationMinutes(segment.minutes, sleepLocale)} · ${Math.round(segment.percent)}%`}
            aria-label={`${labelFor(segment.key)}: ${formatDurationMinutes(segment.minutes, sleepLocale)} (${Math.round(segment.percent)}%)`}
            onMouseEnter={() => setActiveKey(segment.key)}
            onFocus={() => setActiveKey(segment.key)}
            onClick={() => setActiveKey(segment.key)}
            onBlur={() => setActiveKey(null)}
          />
        ))}
      </div>
    </div>
  );
});
