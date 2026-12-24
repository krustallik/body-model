import { useRef, useState, PointerEvent as ReactPointerEvent } from "react";
import { classifyPointerSwipe, isEditableSwipeTarget } from "@/app/training/horizontal-swipe";
import { FibreInline } from "./diary-fibre";
import { DisplayValue, type Entry, Icon, ICON_PENCIL, ICON_TRASH } from "./diary-shared";
import { portionUnitName } from "@/modules/food-catalog/portion-units";
import styles from "./diary.module.css";
import { unitLabel } from "./diary-shared";

// Width of the swipe actions on phones: the edit button, then the delete button filling the rest.
const ACTION_WIDTH = 112;

// Releasing a swipe past this share of the row deletes the entry (after the confirmation).
const LONG_SWIPE = 0.75;

// One diary row. On phones it slides left: a short swipe reveals edit and delete, a long one (past three quarters of the row) arms delete and removes the entry after confirmation.
export function EntryRow({ entry, uk, intlLocale, unavailableLabel, open, onOpenChange, onEdit, onDelete, showFibre = false }: {
  entry: Entry; uk: boolean; intlLocale: string; unavailableLabel: string; open: boolean; showFibre?: boolean;
  onOpenChange: (open: boolean) => void; onEdit: () => void; onDelete: () => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [armed, setArmed] = useState(false);
  const gesture = useRef<{ id: number; startX: number; startY: number; base: number; width: number; moved: boolean } | null>(null);
  const offset = drag ?? (open ? -ACTION_WIDTH : 0);
  const format = (value: number) => new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(value);
  const amountText = `${entry.portionLabel ? `${format(entry.portionCount ?? 0)} × ${portionUnitName(entry.portionLabel, uk)} · ` : ""}${format(entry.amount)} ${unitLabel(entry.unit, uk)}`;

  function travel(dx: number, current: { base: number; width: number }): number {
    return Math.max(-current.width, Math.min(0, current.base + dx));
  }

  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.pointerType === "mouse" || isEditableSwipeTarget(event.target)) return;
    gesture.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, base: open ? -ACTION_WIDTH : 0, width: event.currentTarget.offsetWidth, moved: false };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      // A mostly vertical move is a page scroll, so the row leaves the gesture alone.
      if (Math.abs(dy) > Math.abs(dx)) { gesture.current = null; return; }
      current.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const next = travel(dx, current);
    setDrag(next);
    setArmed(next <= -current.width * LONG_SWIPE);
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLElement>) {
    const current = gesture.current;
    gesture.current = null;
    setDrag(null);
    setArmed(false);
    if (!current || current.id !== event.pointerId || !current.moved) return;
    const final = travel(event.clientX - current.startX, current);
    if (final <= -current.width * LONG_SWIPE) {
      onOpenChange(false);
      onDelete();
      return;
    }
    const swipe = classifyPointerSwipe({ startX: current.startX, startY: current.startY, endX: event.clientX, endY: event.clientY, viewportWidth: window.innerWidth });
    onOpenChange(swipe.type === "horizontal" ? swipe.direction === "left" : final < -ACTION_WIDTH / 2);
  }

  function onPointerCancel() {
    gesture.current = null;
    setDrag(null);
    setArmed(false);
  }

  return (
    <div className={styles.entryShell}>
      <div className={styles.entryActions} style={offset !== 0 ? { width: `${Math.max(ACTION_WIDTH, -offset)}px` } : undefined}>
        <button type="button" className={`${styles.iconButton} ${styles.editAction}`} onClick={onEdit} aria-label={uk ? `Змінити ${entry.name}` : `Edit ${entry.name}`} title={uk ? "Змінити" : "Edit"}>
          <Icon path={ICON_PENCIL} />
        </button>
        <button type="button" className={`${styles.iconButton} ${styles.deleteButton}`} data-armed={armed || undefined} onClick={onDelete} aria-label={uk ? `Видалити ${entry.name}` : `Delete ${entry.name}`} title={uk ? "Видалити" : "Delete"}>
          <Icon path={ICON_TRASH} />
          <span className={styles.armedLabel}>{uk ? "Видалити" : "Delete"}</span>
        </button>
      </div>
      <article
        className={styles.entryBody}
        data-dragging={drag !== null || undefined}
        style={offset !== 0 ? { transform: `translateX(${offset}px)` } : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerCancel}
        onClick={() => { if (open) onOpenChange(false); }}
      >
        <div className={styles.entryMain}>
          <strong>{entry.name}{entry.aiAssisted && <small className={styles.aiMark} title={uk ? "Записано ШІ-агентом" : "Written by an AI agent"}>{uk ? "ШІ" : "AI"}</small>}</strong>
          {entry.quick ? <span className={styles.quickTag}>{uk ? "Швидке додавання" : "Quick entry"}</span> : entry.brand && <span>{entry.brand}</span>}
          {!entry.quick && <small>{amountText}</small>}
        </div>
        <div className={styles.entryEnergy}>
          <strong><DisplayValue value={entry.caloriesKcal} locale={intlLocale} unavailableLabel={unavailableLabel} /> <small>{uk ? "ккал" : "kcal"}</small></strong>
          <span>{uk ? "Б" : "P"} <DisplayValue value={entry.proteinG} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /> · {uk ? "Ж" : "F"} <DisplayValue value={entry.fatG} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /> · {uk ? "В" : "C"} <DisplayValue value={entry.carbsG} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></span>
          {showFibre && <FibreInline value={entry.fibreG} untracked={entry.fibreUntracked ?? true} locale={intlLocale} uk={uk} />}
        </div>
      </article>
    </div>
  );
}
