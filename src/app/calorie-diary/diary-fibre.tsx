import { useEffect, useState } from "react";
import { DisplayValue } from "./diary-shared";
import styles from "./diary.module.css";

/** What the diary needs to know about fibre: whether to show it, and the norm computed from the profile. */
export type FibreState = { tracking: boolean; reference: { grams: number; ageYears: number } | null };

const OFF: FibreState = { tracking: false, reference: null };

/**
 * Reads the profile's fibre switch once. Until it answers, and when it cannot, fibre stays hidden: the switch is off by
 * default, so an unreadable answer never shows a figure the person did not ask for.
 */
export function useFibrePreference(): FibreState {
  const [state, setState] = useState<FibreState>(OFF);
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch("/api/v1/profile/fibre", { cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const body = await response.json() as { fibreTracking?: boolean; reference?: FibreState["reference"] };
        if (!controller.signal.aborted) setState({ tracking: body.fibreTracking === true, reference: body.reference ?? null });
      } catch {
        // Hidden stays hidden.
      }
    })();
    return () => controller.abort();
  }, []);
  return state;
}

export type FibreStatus = "value" | "untracked" | "unknown";

/** A stated value (0 included) shows as a value. Without one, it matters whether fibre was ever accounted for. */
export function fibreStatus(value: number | null | undefined, untracked: boolean | undefined): FibreStatus {
  if (value !== null && value !== undefined && Number.isFinite(value)) return "value";
  return untracked ? "untracked" : "unknown";
}

export function fibreNote(status: Exclude<FibreStatus, "value">, uk: boolean): string {
  if (status === "untracked") return uk ? "Додано без обліку клітковини" : "Added without fibre tracking";
  return uk ? "Немає даних про клітковину" : "No fibre data";
}

/** "Fibre 2,1" for a stated value; for an unknown one a dash and a mark that says why. Never a zero. */
export function FibreInline({ value, untracked, digits = 1, locale, uk, unit = false, label = uk ? "К" : "Fib" }: {
  value: number | null | undefined; untracked?: boolean; digits?: number; locale: string; uk: boolean; unit?: boolean; label?: string;
}) {
  const status = fibreStatus(value, untracked);
  if (status === "value") {
    return <span className={styles.fibreInline} data-macro="fibre">{label} <strong><DisplayValue value={value as number} digits={digits} locale={locale} unavailableLabel="" /></strong>{unit ? ` ${uk ? "г" : "g"}` : ""}</span>;
  }
  const note = fibreNote(status, uk);
  return <span className={styles.fibreInline} data-macro="fibre" data-fibre-unknown={status} title={note}>{label} <strong aria-label={note}>—</strong>{status === "untracked" && <small className={styles.fibreMark}>{uk ? "без обліку" : "not tracked"}</small>}</span>;
}

/** The day's fibre: just the figure in grams, against the norm when there is one, and a bar. No prose. */
export function FibreSummary({ total, known, unknownCount, reference, locale, uk }: {
  total: number | null; known: number; unknownCount: number; reference: FibreState["reference"]; locale: string; uk: boolean;
}) {
  const fmt = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  const complete = unknownCount === 0;
  const shown = complete ? total : known;
  const share = reference && shown !== null ? Math.min(shown / reference.grams, 1) : 0;
  const unit = uk ? "г" : "g";
  // A partial day keeps its "≥" and says why only in a tooltip, so nothing is hidden and nothing is spelled out under the bar.
  const partialTitle = complete ? undefined : (uk ? `Для ${unknownCount} ${unknownCount === 1 ? "запису" : "записів"} немає даних про клітковину, тому сума неповна` : `${unknownCount} ${unknownCount === 1 ? "entry has" : "entries have"} no fibre data, so the sum is partial`);
  return (
    <div className={styles.fibreLine} data-fibre-summary data-fibre-partial={complete ? undefined : "true"}>
      <div className={styles.fibreHead}>
        <span className={styles.fibreLabel}>{uk ? "Клітковина" : "Fibre"}</span>
        <strong className={styles.fibreValue} title={partialTitle}>
          {shown === null || (!complete && known === 0) ? "—" : `${complete ? "" : "≥ "}${fmt(shown)}`}
          <span className={styles.fibreUnit}> {unit}</span>
          {reference && <span className={styles.fibreOf}> / {fmt(reference.grams)} {unit}</span>}
        </strong>
      </div>
      {reference && <span className={styles.fibreMeter} aria-hidden="true"><span style={{ width: `${share * 100}%` }} /></span>}
    </div>
  );
}
