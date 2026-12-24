import { useId } from "react";
import { HelpTip } from "@/components/help-tip";
import styles from "./forecast.module.css";

type Common = { label: string; min?: number; max?: number; step?: number; unit?: string; help?: string };

function Field({ label, unit, help, children }: Common & { children: (inputId: string) => React.ReactNode }) {
  const inputId = useId();
  return <div className={styles.field}>
    <div className={styles.fieldLabel}>
      <label htmlFor={inputId}>{label}{unit ? ` (${unit})` : ""}</label>
      {help && <HelpTip>{help}</HelpTip>}
    </div>
    {children(inputId)}
  </div>;
}

export function NumberField({ value, onChange, min = 0, max, step = 1, ...common }: Common & { value: number; onChange: (value: number) => void }) {
  return <Field {...common}>{(inputId) => (
    <input id={inputId} type="number" value={value} min={min} max={max} step={step} required onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
  )}</Field>;
}

/** An empty field means "not set" (null), not zero. */
export function OptionalNumberField({ value, onChange, placeholder, min = 0, max, step = 1, ...common }: Common & {
  value: number | null; onChange: (value: number | null) => void; placeholder?: string;
}) {
  return <Field {...common}>{(inputId) => (
    <input id={inputId} type="number" value={value ?? ""} placeholder={placeholder} min={min} max={max} step={step} onChange={(event) => {
      const next = event.currentTarget.valueAsNumber;
      onChange(Number.isNaN(next) ? null : next);
    }} />
  )}</Field>;
}
