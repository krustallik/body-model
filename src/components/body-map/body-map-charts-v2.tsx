"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  BODY_MAP_COARSE_GROUPS_V2,
  type BodyMapAggregationV2,
  type BodyMapCoarseGroupIdV2,
  type BodyMapExerciseTopSetPointV2,
  type BodyMapExerciseVolumePointV2,
  type BodyMapMuscleGroupStatsV2,
  type BodyMapOverviewSessionPointV2,
  type BodyMapRirDistributionV2,
  type BodyMapWeeklyRhythmPointV2,
} from "@/modules/training/body-map-stats-v2";
import styles from "./body-map-stats-panel-v2.module.css";
import { HelpTip } from "@/components/help-tip";

/** The workout page counts only the plates; here the person's own mass counts too, so the numbers differ. */
function tonnageMeaning(uk: boolean): string {
  return uk
    ? "Вага × повторення разом із вашою вагою у вправах, де ви піднімаєте себе (підтягування, віджимання, присідання). На сторінці тренування показано лише вагу снарядів, тому там число менше."
    : "Weight × reps, including your own body mass in exercises where you lift yourself (pull-ups, push-ups, squats). The workout page counts only the added weight, so its number is smaller.";
}

const GRID_COLOR = "#222b28";
const AXIS_COLOR = "#8b9891";
const PRIMARY = "#4db890";
const SECONDARY = "#4a9bab";
const WARM = "#d4a07a";
const TOOLTIP_STYLE = {
  backgroundColor: "#111516",
  border: "1px solid #384640",
  borderRadius: "10px",
  color: "#eef2f0",
  fontSize: "13px",
};

function shortDate(isoDate: string, intlLocale: string): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  return new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short", timeZone: "UTC" }).format(date);
}

function fmt(value: number, intlLocale: string, maxDecimals = 1): string {
  return new Intl.NumberFormat(intlLocale, { maximumFractionDigits: maxDecimals }).format(value);
}

export function OverviewTonnageChart({
  data,
  aggregation,
  uk,
  intlLocale,
}: {
  data: readonly BodyMapOverviewSessionPointV2[];
  aggregation: BodyMapAggregationV2;
  uk: boolean;
  intlLocale: string;
}) {
  if (data.length === 0) return null;
  const chartData = data.map((point) => ({
    ...point,
    label: shortDate(point.date, intlLocale),
  }));
  const unitKg = uk ? "кг" : "kg";
  const setsLabel = uk ? "Підходи" : "Sets";
  const tonnageLabel = uk ? "Тоннаж" : "Tonnage";

  return (
    <section className={styles.chartCard} data-testid="bodymap-overview-tonnage-chart">
      <div className={styles.chartHeader}>
        <h3>{uk ? "Тоннаж і підходи за тренування" : "Tonnage & sets per session"}<HelpTip>{tonnageMeaning(uk)}</HelpTip></h3>
        <span className={styles.chartHint}>
          {aggregation === "week"
            ? (uk ? "Медіана за тренування · по тижнях" : "Median per session · weekly")
            : (uk ? "Кожне тренування" : "Per session")}
        </span>
      </div>
      <div className={styles.chartWrap}>
        <ResponsiveContainer width="100%" height={205}>
          <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={18} />
            <YAxis yAxisId="kg" tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} width={48} />
            <YAxis yAxisId="sets" orientation="right" tick={{ fill: SECONDARY, fontSize: 11 }} axisLine={false} tickLine={false} width={30} allowDecimals={false} />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              formatter={(value, name) => {
                const numeric = typeof value === "number" ? value : Number(value ?? 0);
                if (name === "tonnageKg") return [`${fmt(numeric, intlLocale, 0)} ${unitKg}`, tonnageLabel];
                return [fmt(numeric, intlLocale), setsLabel];
              }}
              labelFormatter={(_label, payload) => {
                const row = payload?.[0]?.payload as (BodyMapOverviewSessionPointV2 & { label: string }) | undefined;
                if (!row) return "";
                const prefix = aggregation === "week" ? (uk ? "Тиждень від " : "Week of ") : "";
                const suffix = aggregation === "week" ? ` · ${row.sessionCount} ${uk ? "трен." : "sess."}` : "";
                return `${prefix}${row.label}${suffix}`;
              }}
            />
            <Bar yAxisId="kg" dataKey="tonnageKg" fill={PRIMARY} fillOpacity={0.72} radius={[4, 4, 0, 0]} maxBarSize={26} isAnimationActive={false} />
            <Line yAxisId="sets" type="monotone" dataKey="sets" stroke={SECONDARY} strokeWidth={2} dot={{ r: 3, fill: SECONDARY }} activeDot={{ r: 5 }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className={styles.legendRow}>
        <span><i style={{ background: PRIMARY }} />{tonnageLabel} ({unitKg})</span>
        <span><i style={{ background: SECONDARY }} />{setsLabel}</span>
      </div>
    </section>
  );
}

export function MuscleDistributionBars({
  groups,
  uk,
  intlLocale,
  onSelectGroup,
}: {
  groups: readonly BodyMapMuscleGroupStatsV2[];
  uk: boolean;
  intlLocale: string;
  onSelectGroup: (groupId: BodyMapCoarseGroupIdV2) => void;
}) {
  const active = [...groups]
    .filter((group) => group.totalSets > 0)
    .sort((a, b) => b.totalSets - a.totalSets || b.primarySets - a.primarySets);
  if (active.length === 0) return null;
  const maxSets = Math.max(1, active[0]!.totalSets);
  const labelMap = new Map(BODY_MAP_COARSE_GROUPS_V2.map((def) => [def.id, uk ? def.labelUk : def.labelEn]));

  return (
    <section className={styles.chartCard} data-testid="bodymap-muscle-distribution">
      <div className={styles.chartHeader}>
        <h3>{uk ? "Підходи по групах м’язів" : "Sets by muscle group"}</h3>
        <span className={styles.chartHint}>{uk ? "Натисніть м’яз, щоб відкрити вправи" : "Tap a muscle to view exercises"}</span>
      </div>
      <div className={styles.barList}>
        {active.map((group) => {
          const primaryPct = (group.primarySets / maxSets) * 100;
          const assistingPct = (group.assistingSets / maxSets) * 100;
          const label = labelMap.get(group.groupId) ?? group.groupId;
          return (
            <button
              key={group.groupId}
              type="button"
              className={styles.barItem}
              data-testid={`distribution-group-${group.groupId}`}
              onClick={() => onSelectGroup(group.groupId)}
            >
              <div className={styles.barItemTop}>
                <span>{label}</span>
                <strong>{fmt(group.totalSets, intlLocale, 0)}</strong>
              </div>
              <div className={styles.barTrack} aria-hidden="true">
                {group.primarySets > 0 && <div className={styles.barFillPrimary} style={{ width: `${primaryPct}%` }} />}
                {group.assistingSets > 0 && <div className={styles.barFillAssisting} style={{ width: `${assistingPct}%` }} />}
              </div>
            </button>
          );
        })}
      </div>
      <div className={styles.legendRow}>
        <span><i style={{ background: PRIMARY }} />{uk ? "Основні підходи" : "Primary sets"}</span>
        <span><i style={{ background: SECONDARY }} />{uk ? "Допоміжні підходи" : "Assisting sets"}</span>
      </div>
    </section>
  );
}

export function WeeklyRhythmChart({
  data,
  uk,
  intlLocale,
}: {
  data: readonly BodyMapWeeklyRhythmPointV2[];
  uk: boolean;
  intlLocale: string;
}) {
  if (data.length === 0) return null;
  const chartData = data.map((point) => ({
    ...point,
    label: shortDate(point.weekStart, intlLocale),
  }));

  return (
    <section className={styles.chartCard} data-testid="bodymap-weekly-rhythm-chart">
      <div className={styles.chartHeader}>
        <h3>{uk ? "Ритм тренувань по тижнях" : "Weekly training rhythm"}</h3>
        <span className={styles.chartHint}>{uk ? "Тренувань на тиждень" : "Sessions per week"}</span>
      </div>
      <div className={styles.chartWrap}>
        <ResponsiveContainer width="100%" height={165}>
          <BarChart data={chartData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
            <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} width={36} />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              formatter={(value, _name, item) => {
                const payload = item?.payload as BodyMapWeeklyRhythmPointV2 | undefined;
                const setsNote = payload ? ` (${payload.sets} ${uk ? "підх." : "sets"})` : "";
                return [`${String(value)}${setsNote}`, uk ? "Тренувань" : "Sessions"];
              }}
              labelFormatter={(label) => `${uk ? "Тиждень від " : "Week of "}${String(label)}`}
            />
            <Bar dataKey="sessions" fill={SECONDARY} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

export function RirDistributionCard({
  rir,
  uk,
  intlLocale,
}: {
  rir: BodyMapRirDistributionV2;
  uk: boolean;
  intlLocale: string;
}) {
  const known = rir.rir01 + rir.rir23 + rir.rir4Plus;
  if (rir.totalSets === 0) return null;
  const pct = (count: number) => (known > 0 ? Math.round((count / known) * 100) : 0);

  return (
    <section className={styles.chartCard} data-testid="bodymap-rir-distribution">
      <div className={styles.chartHeader}>
        <h3>{uk ? "Розподіл зусилля (RIR)" : "Effort distribution (RIR)"}</h3>
        <span className={styles.chartHint}>
          {rir.medianRir !== null
            ? (uk ? `Медіана RIR: ${fmt(rir.medianRir, intlLocale)}` : `Median RIR: ${fmt(rir.medianRir, intlLocale)}`)
            : (uk ? "RIR не записано" : "No RIR logged")}
        </span>
      </div>
      {known === 0 ? (
        <p className={styles.emptyNote}>{uk ? "У цьому періоді підходи записані без RIR." : "Sets in this period have no logged RIR."}</p>
      ) : (
        <>
          <div className={styles.rirBar} aria-hidden="true">
            {rir.rir01 > 0 && <div style={{ width: `${(rir.rir01 / known) * 100}%`, background: "#c96b6b" }} />}
            {rir.rir23 > 0 && <div style={{ width: `${(rir.rir23 / known) * 100}%`, background: PRIMARY }} />}
            {rir.rir4Plus > 0 && <div style={{ width: `${(rir.rir4Plus / known) * 100}%`, background: SECONDARY }} />}
          </div>
          <div className={styles.rirStats}>
            <div><span><i style={{ background: "#c96b6b" }} />RIR 0–1</span><strong>{rir.rir01} ({pct(rir.rir01)}%)</strong></div>
            <div><span><i style={{ background: PRIMARY }} />RIR 2–3</span><strong>{rir.rir23} ({pct(rir.rir23)}%)</strong></div>
            <div><span><i style={{ background: SECONDARY }} />RIR 4+</span><strong>{rir.rir4Plus} ({pct(rir.rir4Plus)}%)</strong></div>
          </div>
          {rir.unknown > 0 && (
            <p className={styles.smallMeta}>
              {uk ? `Без RIR: ${rir.unknown} підх.` : `Without RIR: ${rir.unknown} sets`}
            </p>
          )}
        </>
      )}
    </section>
  );
}

export function ExerciseTopSetChart({
  data,
  resistanceType,
  aggregation,
  uk,
  intlLocale,
}: {
  data: readonly BodyMapExerciseTopSetPointV2[];
  resistanceType: string;
  aggregation: BodyMapAggregationV2;
  uk: boolean;
  intlLocale: string;
}) {
  if (data.length === 0) return null;
  const hasWeight = data.some((point) => point.weightKg !== null && point.weightKg >= 0);
  const unitKg = uk ? "кг" : "kg";
  const weightLabel = resistanceType === "RESISTANCE_BAND"
    ? (uk ? "Макс. опір" : "Max resistance")
    : (uk ? "Макс. вага" : "Max weight");
  const repsLabel = uk ? "Повторення" : "Reps";
  const chartData = data.map((point) => ({
    ...point,
    label: shortDate(point.date, intlLocale),
  }));

  return (
    <section className={styles.chartCard} data-testid="bodymap-exercise-topset-chart">
      <div className={styles.chartHeader}>
        <h3>{hasWeight ? (uk ? "Максимальний підхід (вага і повторення)" : "Top set (weight & reps)") : (uk ? "Максимальний підхід (повторення)" : "Top set (reps)")}</h3>
        <span className={styles.chartHint}>
          {aggregation === "week"
            ? (uk ? "Найвища вага тижня" : "Heaviest set of the week")
            : (uk ? "Найвища вага за тренування" : "Heaviest set per session")}
        </span>
      </div>
      <div className={styles.chartWrap}>
        <ResponsiveContainer width="100%" height={210}>
          <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
            <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={16} />
            {hasWeight && <YAxis yAxisId="weight" tick={{ fill: PRIMARY, fontSize: 11 }} axisLine={false} tickLine={false} width={44} domain={["auto", "auto"]} />}
            <YAxis yAxisId="reps" orientation={hasWeight ? "right" : "left"} tick={{ fill: WARM, fontSize: 11 }} axisLine={false} tickLine={false} width={32} allowDecimals={false} />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              formatter={(value, name) => {
                const numeric = typeof value === "number" ? value : Number(value ?? 0);
                if (name === "weightKg") return [`${fmt(numeric, intlLocale)} ${unitKg}`, weightLabel];
                return [fmt(numeric, intlLocale, 0), repsLabel];
              }}
              labelFormatter={(_label, payload) => {
                const row = payload?.[0]?.payload as (BodyMapExerciseTopSetPointV2 & { label: string }) | undefined;
                if (!row) return "";
                const prefix = aggregation === "week" ? (uk ? "Тиждень від " : "Week of ") : "";
                const rirNote = row.rir !== null ? ` · RIR ${row.rir}` : "";
                return `${prefix}${row.label}${rirNote}`;
              }}
            />
            <Bar yAxisId="reps" dataKey="reps" fill={WARM} fillOpacity={0.38} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
            {hasWeight && (
              <Line yAxisId="weight" type="monotone" dataKey="weightKg" stroke={PRIMARY} strokeWidth={2.5} dot={{ r: 4, fill: PRIMARY }} activeDot={{ r: 6 }} connectNulls isAnimationActive={false} />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className={styles.legendRow}>
        {hasWeight && <span><i style={{ background: PRIMARY }} />{weightLabel} ({unitKg})</span>}
        <span><i style={{ background: WARM }} />{repsLabel}</span>
      </div>
    </section>
  );
}

export function ExerciseVolumeChart({
  data,
  aggregation,
  uk,
  intlLocale,
}: {
  data: readonly BodyMapExerciseVolumePointV2[];
  aggregation: BodyMapAggregationV2;
  uk: boolean;
  intlLocale: string;
}) {
  if (data.length === 0) return null;
  const hasTonnage = data.some((point) => point.tonnageKg !== null && point.tonnageKg >= 0);
  const unitKg = uk ? "кг" : "kg";
  const chartData = data.map((point) => ({
    ...point,
    label: shortDate(point.date, intlLocale),
  }));

  return (
    <section className={styles.chartCard} data-testid="bodymap-exercise-volume-chart">
      <div className={styles.chartHeader}>
        <h3>{uk ? "Об’єм за тренування (тоннаж, підходи, повторення)" : "Session volume (tonnage, sets, reps)"}<HelpTip>{tonnageMeaning(uk)}</HelpTip></h3>
        <span className={styles.chartHint}>
          {aggregation === "week"
            ? (uk ? "Медіана за тренування · по тижнях" : "Median per session · weekly")
            : (uk ? "За тренування" : "Per session")}
        </span>
      </div>
      <div className={styles.chartWrap}>
        <ResponsiveContainer width="100%" height={205}>
          <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={16} />
            {hasTonnage && <YAxis yAxisId="kg" tick={{ fill: AXIS_COLOR, fontSize: 11 }} axisLine={false} tickLine={false} width={48} />}
            <YAxis yAxisId="reps" orientation={hasTonnage ? "right" : "left"} tick={{ fill: SECONDARY, fontSize: 11 }} axisLine={false} tickLine={false} width={34} allowDecimals={false} />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              formatter={(value, name) => {
                const numeric = typeof value === "number" ? value : Number(value ?? 0);
                if (name === "tonnageKg") return [`${fmt(numeric, intlLocale, 0)} ${unitKg}`, uk ? "Тоннаж" : "Tonnage"];
                if (name === "sets") return [fmt(numeric, intlLocale), uk ? "Підходи" : "Sets"];
                return [fmt(numeric, intlLocale), uk ? "Повторення" : "Reps"];
              }}
              labelFormatter={(_label, payload) => {
                const row = payload?.[0]?.payload as (BodyMapExerciseVolumePointV2 & { label: string }) | undefined;
                if (!row) return "";
                const prefix = aggregation === "week" ? (uk ? "Тиждень від " : "Week of ") : "";
                return `${prefix}${row.label} · ${fmt(row.sets, intlLocale)} ${uk ? "підх." : "sets"}`;
              }}
            />
            {hasTonnage && <Bar yAxisId="kg" dataKey="tonnageKg" fill={PRIMARY} fillOpacity={0.65} radius={[4, 4, 0, 0]} maxBarSize={26} isAnimationActive={false} />}
            <Line yAxisId="reps" type="monotone" dataKey="reps" stroke={SECONDARY} strokeWidth={2} dot={{ r: 3, fill: SECONDARY }} activeDot={{ r: 5 }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className={styles.legendRow}>
        {hasTonnage && <span><i style={{ background: PRIMARY }} />{uk ? "Тоннаж" : "Tonnage"} ({unitKg})</span>}
        <span><i style={{ background: SECONDARY }} />{uk ? "Повторення" : "Reps"}</span>
      </div>
    </section>
  );
}
