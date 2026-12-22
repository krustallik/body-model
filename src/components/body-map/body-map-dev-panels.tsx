"use client";

import { Component, useEffect, type CSSProperties, type ReactNode } from "react";
import type { AnatomyIdV2, BodyMapGroupIdV2 } from "@/modules/training/body-map-catalog-v2";
import type { BodyMapGroupExposureV2 } from "@/modules/training/body-map-training-exposure-v2";
import { bodyMapAnatomyLabel, bodyMapGroupLabel, bodyMapGroupNote } from "./body-map-localization";
import styles from "./body-map-experience.module.css";

type DevGroupLike = {
  groupId: BodyMapGroupIdV2;
  label: string;
  note: string;
  fallbackAnchor: readonly [number, number];
  subregions: ReadonlyArray<{ anatomyId: AnatomyIdV2; label: string; representedMeshIds: readonly string[] }>;
};

type SupportedRegionLike = {
  meshId: string;
  depthLayer: "superficial" | "deep";
};

export function exposureLabel(exposure: BodyMapGroupExposureV2 | null | undefined, uk: boolean) {
  if (!exposure) return uk ? "Немає записаних підходів" : "No recorded sets";
  if (exposure.status === "recorded-direct") return uk ? (exposure.indirectUniqueSetCount && exposure.indirectUniqueSetCount > 0 ? "Основні й допоміжні підходи" : "Основні підходи") : (exposure.indirectUniqueSetCount && exposure.indirectUniqueSetCount > 0 ? "Primary and assisting sets" : "Primary sets");
  if (exposure.status === "recorded-indirect") return uk ? "Допоміжні підходи" : "Assisting sets";
  return uk ? "Немає записаних підходів" : "No recorded sets";
}

function exposureCountLabel(exposure: BodyMapGroupExposureV2 | null | undefined, uk: boolean) {
  if (!exposure) return null;
  const { directUniqueSetCount, indirectUniqueSetCount, totalUniqueSetCount } = exposure;
  if (directUniqueSetCount === null || indirectUniqueSetCount === null || totalUniqueSetCount === null) return null;
  const format = (value: number) => new Intl.NumberFormat(uk ? "uk-UA" : "en-US").format(value);
  return uk
    ? `Основні: ${format(directUniqueSetCount)} · допоміжні: ${format(indirectUniqueSetCount)} · унікальні разом: ${format(totalUniqueSetCount)}`
    : `Primary: ${format(directUniqueSetCount)} · assisting: ${format(indirectUniqueSetCount)} · unique total: ${format(totalUniqueSetCount)}`;
}

export function GroupList({ groups, exposureStates, hoveredGroupId, onHover, onSelect, locale, compact = false }: {
  groups: readonly DevGroupLike[];
  exposureStates: readonly BodyMapGroupExposureV2[];
  hoveredGroupId: BodyMapGroupIdV2 | null;
  onHover: (groupId: BodyMapGroupIdV2 | null) => void;
  onSelect: (groupId: BodyMapGroupIdV2) => void;
  locale: "uk" | "en";
  compact?: boolean;
}) {
  const uk = locale === "uk";
  const stateByGroup = new Map(exposureStates.map((state) => [state.groupId, state]));
  const recorded = groups.filter((group) => ["recorded-direct", "recorded-indirect"].includes(stateByGroup.get(group.groupId)?.status ?? ""))
    .sort((left, right) => Number(stateByGroup.get(left.groupId)?.status !== "recorded-direct") - Number(stateByGroup.get(right.groupId)?.status !== "recorded-direct"));
  const withoutRecorded = groups.filter((group) => !["recorded-direct", "recorded-indirect"].includes(stateByGroup.get(group.groupId)?.status ?? ""));
  const renderGroup = (group: DevGroupLike, muted = false) => {
    const exposure = stateByGroup.get(group.groupId);
    const counts = exposureCountLabel(exposure, uk);
    return <button
      className={`${styles.groupButton} ${hoveredGroupId === group.groupId ? styles.groupButtonHovered : ""} ${muted ? styles.groupButtonUnrecorded : ""}`}
      data-testid={`group-select-${group.groupId}`}
      data-exposure-status={exposure?.status ?? "unavailable"}
      key={group.groupId}
      title={bodyMapGroupNote(group.groupId, group.note, locale)}
      onMouseEnter={() => onHover(group.groupId)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(group.groupId)}
      onBlur={() => onHover(null)}
      onClick={() => onSelect(group.groupId)}
    >
      <span>{bodyMapGroupLabel(group.groupId, group.label, locale)}</span><small>{exposureLabel(exposure, uk)}</small>{counts && <small data-testid={`group-exposure-counts-${group.groupId}`}>{counts}</small>}<b>›</b>
    </button>;
  };
  return <div className={`${styles.groupList} ${compact ? styles.groupListCompact : ""}`}>
    {recorded.length > 0 && <section className={styles.exposureSection}><h3>{uk ? "Записані підходи" : "Recorded exposure"}</h3>{recorded.map((group) => renderGroup(group))}</section>}
    {withoutRecorded.length > 0 && <section className={styles.exposureSection}><h3>{uk ? "Інші групи" : "Other muscles"}</h3>{withoutRecorded.map((group) => renderGroup(group, true))}</section>}
    {groups.filter((group) => !stateByGroup.has(group.groupId)).map((group) => renderGroup(group, true))}
  </div>;
}

export function SubregionList({ group, supportedRegions, locale, onSelect }: {
  group: DevGroupLike;
  supportedRegions: readonly SupportedRegionLike[];
  locale: "uk" | "en";
  onSelect: (anatomyId: AnatomyIdV2) => void;
}) {
  const uk = locale === "uk";
  return <div className={styles.subregionList}>
    {group.subregions.map((subregion) => {
      const representedMeshIds = subregion.representedMeshIds;
      const regionRows = supportedRegions.filter(({ meshId }) => representedMeshIds.includes(meshId));
      const hasDeepGeometry = regionRows.some(({ depthLayer }) => depthLayer === "deep");
      const availability = hasDeepGeometry ? uk ? "Глибокий м’яз" : "Deep muscle" : uk ? "М’яз" : "Muscle";
      return <button key={subregion.anatomyId} data-testid={`subregion-${subregion.anatomyId}`} onClick={() => onSelect(subregion.anatomyId)}>
        <span>{bodyMapAnatomyLabel(subregion.anatomyId, subregion.label, locale)}</span><small>{availability}</small>
      </button>;
    })}
  </div>;
}

export function TwoDimensionalFallback({ groups, locale, onSelectGroup, onReady }: {
  groups: readonly DevGroupLike[];
  locale: "uk" | "en";
  onSelectGroup: (groupId: BodyMapGroupIdV2) => void;
  onReady?: () => void;
}) {
  const uk = locale === "uk";
  useEffect(() => { onReady?.(); }, [onReady]);
  return <div className={styles.fallback2d} data-testid="body-map-2d-fallback">
    <div className={styles.fallbackHeading}><p className={styles.kicker}>{uk ? "РЕЗЕРВНА 2D КАРТА ТІЛА" : "2D BODY MAP FALLBACK"}</p><strong>{uk ? "Вибери групу" : "Choose a group"}</strong><span>{uk ? "Спільна таксономія · WebGL недоступний" : "Shared taxonomy IDs · WebGL unavailable"}</span></div>
    <div className={styles.fallbackBody} role="group" aria-label={uk ? "Схематичний вибір групи м’язів" : "Schematic anatomy group picker"}>
      <svg viewBox="0 0 300 700" aria-hidden="true" className={styles.bodySilhouette}>
        <circle cx="150" cy="56" r="35" /><path d="M132 91h36v29h-36zM117 119q33-20 66 0l24 22-10 123q-39 25-94 0l-10-123zM114 127 76 145 50 252l20 8 45-92M186 127l38 18 26 107-20 8-45-92M104 264q46 23 92 0l17 42-31 24h-64l-31-24zM118 326h27l-9 142-25 130-23-3 10-153zM155 326h27l20 116 9 153-23 3-25-130z" />
      </svg>
      {groups.map((group) => <button key={group.groupId} className={styles.fallbackHotspot} style={{ left: `${group.fallbackAnchor[0]}%`, top: `${group.fallbackAnchor[1]}%` } as CSSProperties} aria-label={`${uk ? "Вибрати" : "Select"} ${bodyMapGroupLabel(group.groupId, group.label, locale)}`} data-testid={`fallback-group-${group.groupId}`} onClick={() => onSelectGroup(group.groupId)}><span>{bodyMapGroupLabel(group.groupId, group.label, locale)}</span></button>)}
    </div>
    <div className={styles.fallbackGroupList} role="group" aria-label={uk ? "Список груп для вибору" : "Selectable muscle groups"}>
      {groups.map((group) => <button key={group.groupId} type="button" className={styles.fallbackGroupOption} data-testid={`fallback-list-${group.groupId}`} onClick={() => onSelectGroup(group.groupId)}>{bodyMapGroupLabel(group.groupId, group.label, locale)}</button>)}
    </div>
    <p className={styles.fallbackNote}>{uk ? "Схематичні ділянки слугують для навігації, а не для анатомічної сегментації. Список груп і деталізація використовують ту саму версійну таксономію, що й 3D-сцена." : "Schematic regions are navigation aids, not anatomical segmentation. The group list and subregion detail use the same versioned taxonomy as the 3D scene."}</p>
  </div>;
}

type SceneErrorBoundaryProps = { children: ReactNode; fallback: ReactNode; onError?: (error: Error) => void };
type SceneErrorBoundaryState = { hasError: boolean };
export class SceneErrorBoundary extends Component<SceneErrorBoundaryProps, SceneErrorBoundaryState> {
  state: SceneErrorBoundaryState = { hasError: false };
  static getDerivedStateFromError(): SceneErrorBoundaryState { return { hasError: true }; }
  componentDidCatch(error: Error) { this.props.onError?.(error); }
  render() { return this.state.hasError ? this.props.fallback : this.props.children; }
}
