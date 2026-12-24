import { useState, type FormEvent } from "react";
import { DiaryDialog, emptyNutrientText, localizedError, type NutrientText, type Product, readNutrient, responseJson, statFieldColor, statKeys, type Unit, confirmMacroEnergy } from "./diary-shared";
import styles from "./diary.module.css";
import { BarcodeIcon, placeCaretAtEnd, sanitizeAmountText, unitBasis, unitLabel, unitName, UNITS } from "./diary-shared";
import { BarcodeScanner } from "./scanner";

const round2 = (value: number) => Math.round(value * 100) / 100;

// Creates a catalog product from typed values. The nutrition is entered for a base amount (100 g by default) that can be
// changed to another number or to ml; it is stored per 100 units, like every other catalog product.
export function NewProductDialog({ uk, intlLocale, initialName, initialBarcode, onClose, onCreated, onExisting, fibreTracking = false }: {
  fibreTracking?: boolean; uk: boolean; intlLocale: string; initialName: string; initialBarcode: string | null;
  onClose: () => void; onCreated: (product: Product) => void; onExisting: (product: Product) => void;
}) {
  const [basis, setBasis] = useState("100");
  const [unit, setUnit] = useState<Unit>("g");
  const [values, setValues] = useState<NutrientText>(emptyNutrientText);
  // Optional: empty is unknown, 0 is a stated zero. Only asked for while the profile tracks fibre.
  const [fibreText, setFibreText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // One barcode, one product: set when the typed barcode already belongs to a product in the database.
  const [taken, setTaken] = useState<Product | null>(null);
  // The barcode is optional. It can be typed or filled by the scanner; the scanner opens over the dialog.
  const [barcode, setBarcode] = useState(initialBarcode ?? "");
  const [scanning, setScanning] = useState(false);
  const labels = uk ? ["Калорії", "Білки", "Жири", "Вуглеводи"] : ["Calories", "Protein", "Fat", "Carbs"];
  const units = uk ? ["ккал", "г", "г", "г"] : ["kcal", "g", "g", "g"];
  const unitWord = unitLabel(unit, uk);
  // Switching the measure moves the amount to its natural base (100 for grams or millilitres, 1 for a piece or a serving).
  function changeUnit(next: Unit) {
    setUnit(next);
    setBasis((previous) => (unitBasis(next) === 1 ? (previous === "100" ? "1" : previous) : (previous === "1" ? "100" : previous)));
  }

  const basisNumber = Number(basis.replace(",", "."));
  const basisOk = Number.isFinite(basisNumber) && basisNumber > 0 && basisNumber <= 10_000;
  const reads = statKeys.map((key) => readNutrient(values[key]));
  const complete = reads.every((read) => read.ok && read.value !== null);
  const fibreRead = readNutrient(fibreText);
  const per100 = basisOk && complete && (!fibreTracking || fibreRead.ok) ? statKeys.map((_, index) => round2((reads[index].value as number) * unitBasis(unit) / basisNumber)) : null;
  const format = (value: number) => new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(value);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const brand = String(data.get("brand") ?? "").trim() || null;
    const fibrePer100 = fibreTracking && fibreRead.value !== null ? round2(fibreRead.value * unitBasis(unit) / basisNumber) : null;
    const code = barcode.trim() || null;
    if (!name || per100 === null || (code !== null && !/^\d{8,14}$/.test(code))) {
      setError(uk ? "Вкажіть назву, штрихкод (8–14 цифр, якщо є) і всі чотири значення." : "Enter a name, a barcode (8–14 digits, if any) and all four values.");
      return;
    }
    if (!confirmMacroEnergy({ caloriesKcal: per100[0], proteinG: per100[1], fatG: per100[2], carbsG: per100[3] }, uk)) return;
    setSaving(true);
    setError("");
    setTaken(null);
    try {
      const response = await fetch("/api/v1/food-catalog", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, brand, barcode: code, unit, caloriesKcal: per100[0], proteinG: per100[1], fatG: per100[2], carbsG: per100[3], ...(fibreTracking ? { fibreG: fibrePer100 } : {}) }),
      });
      if (response.status === 409) {
        const conflict = await response.json().catch(() => null) as { error?: string; product?: Product } | null;
        if (conflict?.error === "barcode_taken" && conflict.product) {
          setTaken(conflict.product);
          setSaving(false);
          return;
        }
      }
      const body = await responseJson<{ product: Product }>(response);
      onCreated(body.product);
    } catch (caught) {
      setError(localizedError(caught, uk));
      setSaving(false);
    }
  }

  return (
    <DiaryDialog
      titleId="new-product-title"
      title={uk ? "Новий продукт" : "New food"}
      description={uk ? "Продукт потрапить у базу, і його зможуть знайти всі. Він буде без зеленої галочки: її мають лише продукти з перевіреної бази." : "The food is added to the database and anyone can find it. It carries no green tick: only foods from the verified database do."}
      closeLabel={uk ? "Закрити" : "Close"}
      busy={saving}
      onClose={onClose}
    >
      {scanning && <BarcodeScanner locale={uk ? "uk" : "en"} onClose={() => setScanning(false)} onCode={(code) => { setBarcode(code); setTaken(null); setScanning(false); }} />}
      <form className={styles.editorForm} onSubmit={(event) => void onSubmit(event)}>
        <label>{uk ? "Назва" : "Name"}<input name="name" required maxLength={200} defaultValue={initialName} data-autofocus /></label>
        <label>{uk ? "Марка або виробник" : "Brand"}<input name="brand" maxLength={120} /></label>
        <div className={styles.barcodeField}>
          <label htmlFor="new-product-barcode">{uk ? "Штрихкод (необов'язково)" : "Barcode (optional)"}</label>
          <div className={styles.searchField}>
            <input id="new-product-barcode" name="barcode" inputMode="numeric" pattern="\d{8,14}" placeholder={uk ? "8–14 цифр" : "8–14 digits"} value={barcode} onChange={(event) => setBarcode(event.target.value.replace(/[^\d]/g, ""))} />
            <button className={styles.scanButton} type="button" onClick={() => setScanning(true)} aria-label={uk ? "Сканувати штрихкод" : "Scan barcode"} title={uk ? "Сканувати штрихкод" : "Scan barcode"}>
              <BarcodeIcon />
            </button>
          </div>
        </div>
        <fieldset className={styles.nutrientFields}>
          <legend>{uk ? "Харчова цінність на" : "Nutrition per"}</legend>
          <label className={styles.basisRow}>
            <span>{uk ? "Кількість і міра" : "Amount and unit"}</span>
            <div className={styles.amountInput}>
              <input type="text" inputMode="decimal" autoComplete="off" required value={basis} onFocus={(event) => placeCaretAtEnd(event.currentTarget)} onChange={(event) => setBasis(sanitizeAmountText(event.target.value))} aria-label={uk ? "Кількість, на яку вказана харчова цінність" : "Amount the nutrition is given for"} />
              <select value={unit} onChange={(event) => changeUnit(event.target.value as Unit)} aria-label={uk ? "Міра" : "Unit"}>
                {UNITS.map((item) => <option key={item} value={item}>{unitName(item, uk)}</option>)}
              </select>
            </div>
          </label>
          {statKeys.map((key, index) => (
            <label key={key} data-macro={statFieldColor[key]}>{labels[index]}
              <span className={styles.fieldRow}><input type="number" inputMode="decimal" min="0" max="100000" step="any" required value={values[key]} onChange={(event) => setValues((previous) => ({ ...previous, [key]: event.target.value }))} /><small>{units[index]}</small></span>
            </label>
          ))}
          {fibreTracking && (
            <label data-macro="fibre">{uk ? "Клітковина" : "Fibre"}
              <span className={styles.fieldRow}><input type="number" inputMode="decimal" min="0" max="100000" step="any" placeholder="—" value={fibreText} onChange={(event) => setFibreText(event.target.value)} /><small>{uk ? "г" : "g"}</small></span>
            </label>
          )}
        </fieldset>
        {per100 !== null && basisNumber !== unitBasis(unit) && (
          <p className={styles.hint} aria-live="polite">{uk ? `У базі збережемо на ${unitBasis(unit)} ${unitWord}: ` : `Stored per ${unitBasis(unit)} ${unitWord}: `}{format(per100[0])} {uk ? "ккал" : "kcal"} · {uk ? "Б" : "P"} {format(per100[1])} · {uk ? "Ж" : "F"} {format(per100[2])} · {uk ? "В" : "C"} {format(per100[3])}</p>
        )}
        {taken && (
          <div className={`${styles.error} ${styles.barcodeTaken}`} role="alert">
            <p>{uk ? `Цей штрихкод уже є в базі: «${taken.name}»${taken.brand ? `, ${taken.brand}` : ""}. Один штрихкод — один продукт, тому новий додати не можна.` : `This barcode is already in the database: “${taken.name}”${taken.brand ? `, ${taken.brand}` : ""}. One barcode is one food, so a new one cannot be added.`}</p>
            <button type="button" className={styles.secondaryButton} onClick={() => onExisting(taken)}>{uk ? "Відкрити цей продукт і виправити" : "Open that food and correct it"}</button>
          </div>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <button type="button" className={styles.secondaryButton} onClick={onClose} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button>
          <button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? (uk ? "Зберігаємо…" : "Saving…") : (uk ? "Додати в базу й записати" : "Add to database and log")}</button>
        </div>
      </form>
    </DiaryDialog>
  );
}
