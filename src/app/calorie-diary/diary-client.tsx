"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { MEAL_SLOTS, MEAL_SLOT_LABELS, type MealSlot } from "@/modules/calorie-diary/meal-slots";
import { BarcodeScanner } from "./scanner";
import styles from "./diary.module.css";

type Nutrients = { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };
type Unit = "g" | "ml";
type Portion = { sortOrder: number; label: string; amount: number };
type Product = Nutrients & { id?: string; name: string; brand: string | null; barcode: string | null; unit: Unit; portions?: Portion[] };
type Entry = Nutrients & { id: string | number; date: string; name: string; brand: string | null; barcode: string | null; amount: number; unit: Unit; mealSlot: MealSlot; quick: boolean; portionLabel: string | null; portionCount: number | null };
type DiaryResponse = { entries: Entry[]; totals: Nutrients };
type ProductsResponse = { products: Product[] };
// portion: the chosen catalog portion (its sortOrder), or null to log by grams or millilitres.
type Editor = { product: Product; amount: string; mode: "add" | "edit"; entryId?: string | number; mealSlot: MealSlot; portion: number | null; portionLabel?: string | null };

const emptyNutrients: Nutrients = { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null };
const round = (value: number) => Math.round(value * 10) / 10;

// Macro colors match the History chart series, so the same nutrient reads the same everywhere.
type MacroKey = "proteinG" | "fatG" | "carbsG";
const macroColorKey: Record<MacroKey, string> = { proteinG: "protein", fatG: "fat", carbsG: "carbs" };

async function responseJson<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null) as (T & { error?: string; message?: string }) | null;
  if (!response.ok) throw new Error(body?.message ?? body?.error ?? `Request failed (${response.status})`);
  if (body === null) throw new Error("The server returned an empty response.");
  return body;
}

function DisplayValue({ value, digits = 0, locale, unavailableLabel }: { value: number | null; digits?: number; locale: string; unavailableLabel: string }) {
  if (value === null || !Number.isFinite(value)) return <span aria-label={unavailableLabel}>—</span>;
  return <>{new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)}</>;
}

// A subtotal is unknown when any entry in the group is unknown; it is never shown as zero.
function sumOrNull(values: Array<number | null>): number | null {
  return values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function ukPlural(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "продуктів";
  if (last === 1) return "продукт";
  if (last >= 2 && last <= 4) return "продукти";
  return "продуктів";
}

function parseNutrient(raw: FormDataEntryValue | null): number | null {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (text === "") return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 100_000 ? round(value) : null;
}

function localizedError(error: unknown, uk: boolean): string {
  const message = error instanceof Error ? error.message : "";
  if (/fetch|network/i.test(message)) return uk ? "Не вдалося з’єднатися із сервером. Перевірте мережу й повторіть." : "Could not reach the server. Check your connection and try again.";
  if (message === "unauthorized") return uk ? "Увійдіть в обліковий запис, щоб переглянути щоденник." : "Sign in to view your diary.";
  if (message === "catalog_product_unavailable") return uk ? "Продукт з каталогу більше недоступний. Знайдіть його ще раз." : "That catalog product is no longer available. Search for it again.";
  if (message === "quick_entry_amount_locked") return uk ? "Швидкий запис змінити не можна. Видаліть його й додайте знову." : "A quick entry cannot be resized. Remove it and add it again.";
  return message || (uk ? "Не вдалося виконати запит." : "The request could not be completed.");
}

function BarcodeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path d="M3 4h2v16H3zM6.5 4h1v16h-1zM9.5 4h2v16h-2zM13.5 4h1v16h-1zM16.5 4h1v16h-1zM19 4h2v16h-2z" fill="currentColor" />
    </svg>
  );
}

// Shared dialog shell: closes on Escape and backdrop click, keeps Tab inside the dialog.
function DiaryDialog({ titleId, title, description, closeLabel, busy, onClose, children }: {
  titleId: string; title: string; description: string; closeLabel: string; busy: boolean; onClose: () => void; children: ReactNode;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>("button, input, select")?.focus();
  }, []);
  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) onClose();
        if (event.key === "Tab") {
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled)"));
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
        <div className={styles.dialogHeader}>
          <div><h2 id={titleId}>{title}</h2><p>{description}</p></div>
          <button type="button" className={styles.closeButton} onClick={onClose} disabled={busy} aria-label={closeLabel}>×</button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function CalorieDiaryClient() {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const [date, setDate] = useState(() => todayInCalendarTimeZone());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [totals, setTotals] = useState<Nutrients>(emptyNutrients);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [barcode, setBarcode] = useState("");
  const [catalogMiss, setCatalogMiss] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [mealSlot, setMealSlot] = useState<MealSlot>("breakfast");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickError, setQuickError] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const loadSequence = useRef(0);
  const searchSequence = useRef(0);
  const barcodeSequence = useRef(0);
  const barcodeController = useRef<AbortController | null>(null);
  const actionKeys = useRef(new Map<string, { signature: string; key: string }>());
  const hasMissing = useMemo(() => entries.some((entry) => [entry.caloriesKcal, entry.proteinG, entry.fatG, entry.carbsG].some((value) => value === null)), [entries]);

  const loadDiary = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setLoadError("");
    setEntries([]);
    setTotals(emptyNutrients);
    try {
      const body = await responseJson<DiaryResponse>(await fetch(`/api/v1/calorie-diary?date=${encodeURIComponent(date)}`, { cache: "no-store" }));
      if (sequence !== loadSequence.current) return;
      setEntries(Array.isArray(body.entries) ? body.entries : []);
      setTotals(body.totals ?? emptyNutrients);
    } catch (error) {
      if (sequence === loadSequence.current) setLoadError(localizedError(error, uk));
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [date, uk]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadDiary(), 0);
    return () => window.clearTimeout(timer);
  }, [loadDiary]);

  useEffect(() => {
    const sequence = ++searchSequence.current;
    const term = query.trim();
    if (term.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const body = await responseJson<ProductsResponse>(await fetch(`/api/v1/food-catalog?q=${encodeURIComponent(term)}`, { cache: "no-store", signal: controller.signal }));
        if (sequence === searchSequence.current) setProducts(Array.isArray(body.products) ? body.products : []);
      } catch (error) {
        if (!controller.signal.aborted && sequence === searchSequence.current) setSearchError(localizedError(error, uk));
      } finally {
        if (sequence === searchSequence.current) setSearching(false);
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, uk]);

  const startAdd = useCallback((product: Product) => {
    setActionError("");
    setEditor({ product, amount: "100", mode: "add", mealSlot, portion: null });
  }, [mealSlot]);

  const lookupBarcode = useCallback(async (value: string) => {
    const code = value.trim();
    if (!/^\d{8,14}$/.test(code)) {
      setSearchError(uk ? "Не вдалося прочитати штрихкод. Скануйте ще раз." : "Could not read the barcode. Scan it again.");
      return;
    }
    setBarcode(code);
    setQuery("");
    setSearchError("");
    setCatalogMiss(false);
    setProducts([]);
    setSearching(true);
    searchSequence.current += 1;
    barcodeController.current?.abort();
    const sequence = ++barcodeSequence.current;
    const controller = new AbortController();
    barcodeController.current = controller;
    try {
      const body = await responseJson<ProductsResponse>(await fetch(`/api/v1/food-catalog?barcode=${encodeURIComponent(code)}`, { cache: "no-store", signal: controller.signal }));
      if (sequence !== barcodeSequence.current) return;
      setProducts(Array.isArray(body.products) ? body.products : []);
      if (!body.products?.length) {
        setCatalogMiss(true);
        setSearchError(uk ? "Продукт не знайдений. Додайте його вручну." : "No product found. Add it manually.");
      }
    } catch (error) {
      if (!controller.signal.aborted && sequence === barcodeSequence.current) setSearchError(localizedError(error, uk));
    } finally {
      if (sequence === barcodeSequence.current) {
        setSearching(false);
        barcodeController.current = null;
      }
    }
  }, [uk]);

  function cancelBarcodeLookup() {
    barcodeSequence.current += 1;
    barcodeController.current?.abort();
    barcodeController.current = null;
  }

  function createManualProduct() {
    const name = query.trim();
    setActionError("");
    setEditor({ product: { name, brand: null, barcode: barcode || null, unit: "g", ...emptyNutrients }, amount: "100", mode: "add", mealSlot, portion: null });
  }

  function editEntry(entry: Entry) {
    setActionError("");
    setEditor({ product: { name: entry.name, brand: entry.brand, barcode: entry.barcode, unit: entry.unit, ...emptyNutrients }, amount: String(entry.portionCount ?? entry.amount), mode: "edit", entryId: entry.id, mealSlot: entry.mealSlot, portion: null, portionLabel: entry.portionLabel });
  }

  async function saveEditor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const data = new FormData(event.currentTarget);
    const selectedMeal = String(data.get("mealSlot") ?? editor.mealSlot);
    if (!MEAL_SLOTS.includes(selectedMeal as MealSlot)) {
      setActionError(uk ? "Оберіть прийом їжі." : "Choose a meal.");
      return;
    }
    if (editor.mode === "edit" && editor.entryId) {
      const portionEntry = Boolean(editor.portionLabel);
      const value = Number(String(data.get(portionEntry ? "count" : "amount") ?? "").replace(",", "."));
      if (!Number.isFinite(value) || value <= 0 || value > (portionEntry ? 1000 : 1_000_000)) {
        setActionError(portionEntry
          ? (uk ? "Кількість порцій має бути більшою за нуль." : "Portion count must be greater than zero.")
          : (uk ? "Кількість має бути більшою за нуль." : "Amount must be greater than zero."));
        return;
      }
      setSaving(true); setActionError("");
      try {
        const change = portionEntry ? { portionCount: value } : { amount: value };
        await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(editor.entryId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...change, mealSlot: selectedMeal }) }));
        setEditor(null);
        await loadDiary();
      } catch (error) { setActionError(localizedError(error, uk)); }
      finally { setSaving(false); }
      return;
    }
    const selectedPortion = editor.portion === null ? null : editor.product.portions?.find((portion) => portion.sortOrder === editor.portion) ?? null;
    const amount = Number(String(data.get("amount") ?? "").replace(",", "."));
    const count = Number(String(data.get("count") ?? "").replace(",", "."));
    const name = String(data.get("name") ?? "").trim();
    const brand = String(data.get("brand") ?? "").trim() || null;
    const code = String(data.get("barcode") ?? "").trim() || null;
    // A portion is measured in the product's own unit, so the unit select is not shown for it.
    const unit = (selectedPortion ? editor.product.unit : String(data.get("unit"))) as Unit;
    // Nutrition is sent as typed, so a catalog value with two decimals still matches its product.
    const readNutrient = (key: string) => {
      const raw = String(data.get(key) ?? "").trim();
      if (raw === "") return null;
      const value = Number(raw.replace(",", "."));
      return Number.isFinite(value) && value >= 0 && value <= 100_000 ? value : NaN;
    };
    const nutrients = { caloriesKcal: readNutrient("caloriesKcal"), proteinG: readNutrient("proteinG"), fatG: readNutrient("fatG"), carbsG: readNutrient("carbsG") };
    const sized = selectedPortion ? Number.isFinite(count) && count > 0 && count <= 1000 : Number.isFinite(amount) && amount > 0 && amount <= 1_000_000;
    if (!name || !["g", "ml"].includes(unit) || !sized || Object.values(nutrients).some((value) => typeof value === "number" && !Number.isFinite(value)) || (code !== null && !/^\d{8,14}$/.test(code))) {
      setActionError(uk ? "Перевірте назву, штрихкод і числові значення. Кількість має бути більшою за нуль." : "Check the name, barcode, and numeric values. Amount must be greater than zero.");
      return;
    }
    const unchanged = name === editor.product.name && brand === editor.product.brand && code === editor.product.barcode && unit === editor.product.unit && statKeys.every((key) => nutrients[key] === editor.product[key]);
    const catalogProductId = editor.product.id && unchanged ? editor.product.id : null;
    if (selectedPortion && !catalogProductId) {
      setActionError(uk ? "Щоб записати порцію, не змінюйте назву, марку, штрихкод і показники продукту." : "To log a portion, keep the product name, brand, barcode and nutrition as they are.");
      return;
    }
    const base = { date, name, brand, barcode: code, unit, basisAmount: 100 as const, mealSlot: selectedMeal as MealSlot, catalogProductId, ...nutrients };
    // A portion entry sends its position and count only; the server takes the amount from the catalog.
    const entryBody = selectedPortion ? { ...base, portion: { position: selectedPortion.sortOrder, count } } : { ...base, amount };
    const signature = JSON.stringify(entryBody);
    const previousKey = actionKeys.current.get("entry-create");
    const key = previousKey?.signature === signature ? previousKey.key : crypto.randomUUID();
    actionKeys.current.set("entry-create", { signature, key });
    setSaving(true); setActionError("");
    try {
      await responseJson(await fetch("/api/v1/calorie-diary", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(entryBody) }));
      actionKeys.current.delete("entry-create");
      setEditor(null);
      await loadDiary();
    } catch (error) { setActionError(localizedError(error, uk)); }
    finally { setSaving(false); }
  }

  async function saveQuick(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const selectedMeal = String(data.get("mealSlot") ?? mealSlot);
    const values = { caloriesKcal: parseNutrient(data.get("caloriesKcal")), proteinG: parseNutrient(data.get("proteinG")), fatG: parseNutrient(data.get("fatG")), carbsG: parseNutrient(data.get("carbsG")) };
    if (!name || !MEAL_SLOTS.includes(selectedMeal as MealSlot) || Object.values(values).some((value) => value === null)) {
      setQuickError(uk ? "Введіть назву і числа від 0 до 100 000." : "Enter a name and numbers from 0 to 100,000.");
      return;
    }
    const body = { date, name, mealSlot: selectedMeal as MealSlot, ...values };
    const signature = JSON.stringify(body);
    const previousKey = actionKeys.current.get("quick-create");
    const key = previousKey?.signature === signature ? previousKey.key : crypto.randomUUID();
    actionKeys.current.set("quick-create", { signature, key });
    setSaving(true); setQuickError("");
    try {
      await responseJson(await fetch("/api/v1/calorie-diary/quick", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) }));
      actionKeys.current.delete("quick-create");
      setQuickOpen(false);
      await loadDiary();
    } catch (error) { setQuickError(localizedError(error, uk)); }
    finally { setSaving(false); }
  }

  async function deleteEntry(entry: Entry) {
    const confirmed = window.confirm(uk ? `Видалити «${entry.name}» з цього дня?` : `Remove “${entry.name}” from this day?`);
    if (!confirmed) return;
    setActionError("");
    try {
      await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(entry.id)}`, { method: "DELETE" }));
      await loadDiary();
    } catch (error) { setActionError(localizedError(error, uk)); }
  }

  const statLabels = uk ? ["Калорії", "Білки", "Жири", "Вуглеводи"] : ["Calories", "Protein", "Fat", "Carbs"];
  const statKeys: Array<keyof Nutrients> = ["caloriesKcal", "proteinG", "fatG", "carbsG"];
  const statUnits = uk ? ["ккал", "г", "г", "г"] : ["kcal", "g", "g", "g"];
  const unavailableLabel = uk ? "Немає даних" : "Not available";
  const mealLabel = (slot: MealSlot) => MEAL_SLOT_LABELS[slot][uk ? 0 : 1];
  const mealSelect = (name: string, value: MealSlot, id?: string) => (
    <select id={id} name={name} value={value} onChange={(event) => setMealSlot(event.target.value as MealSlot)}>
      {MEAL_SLOTS.map((slot) => <option key={slot} value={slot}>{mealLabel(slot)}</option>)}
    </select>
  );

  return (
    <main className={styles.page}>
      <a className={styles.skipLink} href="#diary-content">{uk ? "Перейти до щоденника" : "Skip to diary"}</a>
      <div className={styles.navRow}><strong>BodyCast</strong><AppNav active="calorieDiary" /></div>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Харчування · облік за день" : "Nutrition · daily log"}</p>
          <h1>{uk ? "Щоденник калорій" : "Calorie diary"}</h1>
          <p className={styles.intro}>{uk ? "Записуйте продукти й порції. Невідомі дані залишаються невідомими." : "Log foods and portions. Missing nutrition stays unknown."}</p>
        </div>
      </header>

      <section className={styles.dayBar} aria-label={uk ? "Обрана дата" : "Selected date"}>
        <button type="button" className={styles.stepButton} onClick={() => setDate((current) => addCalendarDays(current, -1))} aria-label={uk ? "Попередній день" : "Previous day"}>‹</button>
        <label className={styles.dateLabel}><span>{uk ? "День запису" : "Diary date"}</span><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <button type="button" className={styles.stepButton} onClick={() => setDate((current) => addCalendarDays(current, 1))} aria-label={uk ? "Наступний день" : "Next day"}>›</button>
        <button type="button" className={styles.todayButton} onClick={() => setDate(todayInCalendarTimeZone())}>{uk ? "Сьогодні" : "Today"}</button>
      </section>

      <section className={styles.summary} aria-label={uk ? "Підсумок за день" : "Daily totals"} aria-busy={loading}>
        <div className={styles.summaryHeading}><h2>{uk ? "За день" : "Day total"}</h2><span>{new Intl.DateTimeFormat(intlLocale, { dateStyle: "full", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}</span></div>
        <div className={styles.metrics}>
          {statKeys.map((key, index) => <div className={styles.metric} data-primary={index === 0 || undefined} data-macro={index === 0 ? undefined : macroColorKey[key as MacroKey]} key={key}><span>{statLabels[index]}</span><strong><DisplayValue value={totals[key]} digits={key === "caloriesKcal" ? 0 : 1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong><small>{statUnits[index]}</small></div>)}
        </div>
        {hasMissing && <p className={styles.partialNote} role="status">{uk ? "Підсумок неповний: принаймні для одного продукту немає всіх показників." : "Partial total: one or more products have missing nutrition values."}</p>}
      </section>

      <div className={styles.content} id="diary-content">
        <section className={styles.searchPanel} aria-labelledby="food-search-title">
          <div className={styles.sectionHeading}><div><h2 id="food-search-title">{uk ? "Додати продукт" : "Add food"}</h2><p>{uk ? "Знайдіть за назвою або скануйте штрихкод." : "Search by name or scan a barcode."}</p></div></div>
          <div className={styles.mealRow}>
            <label htmlFor="meal-slot">{uk ? "Прийом їжі" : "Meal"}</label>
            {mealSelect("mealSlot", mealSlot, "meal-slot")}
          </div>
          <label className={styles.fieldLabel} htmlFor="food-search">{uk ? "Назва продукту" : "Food name"}</label>
          <div className={styles.searchField}>
            <input id="food-search" type="search" value={query} onChange={(event) => { const next = event.target.value; cancelBarcodeLookup(); setQuery(next); setBarcode(""); setCatalogMiss(false); setSearchError(""); setProducts([]); setSearching(next.trim().length >= 2); }} placeholder={uk ? "Наприклад, вівсяне молоко" : "For example, oat milk"} autoComplete="off" />
            <button className={styles.scanButton} type="button" onClick={() => setScannerOpen(true)} aria-label={uk ? "Сканувати штрихкод" : "Scan barcode"} title={uk ? "Сканувати штрихкод" : "Scan barcode"}><BarcodeIcon /></button>
          </div>
          <div className={styles.quickRow}>
            <button className={styles.secondaryButton} type="button" onClick={() => { setQuickError(""); setQuickOpen(true); }}>{uk ? "Додати КБЖУ" : "Add macros"}</button>
          </div>
          {searching && <p className={styles.status} role="status">{uk ? "Шукаємо…" : "Searching…"}</p>}
          {searchError && <p className={styles.error} role="alert">{searchError}</p>}
          {products.length > 0 && <ul className={styles.productList}>{products.map((product, index) => <li key={product.id ?? `${product.name}-${product.barcode ?? index}`}><div className={styles.productText}><strong>{product.name}</strong>{product.brand && <span>{product.brand}</span>}<small>{product.caloriesKcal === null ? (uk ? "Калорійність не вказана" : "Calories unavailable") : `${product.caloriesKcal} ${uk ? "ккал" : "kcal"} / 100 ${product.unit}`}</small></div><button className={styles.addButton} type="button" onClick={() => startAdd(product)}>{uk ? "Додати" : "Add"}</button></li>)}</ul>}
          {!searching && (query.trim().length >= 2 || catalogMiss) && products.length === 0 && <div className={styles.noResults}><p>{uk ? "Не знайшли потрібного продукту?" : "Couldn’t find the food?"}</p><button className={styles.textButton} type="button" onClick={createManualProduct}>{uk ? "Внести вручну" : "Enter it manually"}</button></div>}
        </section>

        <section className={styles.entriesPanel} aria-labelledby="entries-title" aria-busy={loading}>
          <div className={styles.sectionHeading}><div><h2 id="entries-title">{uk ? "Записи дня" : "Day entries"}</h2><p>{uk ? `${entries.length} ${ukPlural(entries.length)}` : `${entries.length} ${entries.length === 1 ? "item" : "items"}`}</p></div></div>
          {loadError && <p className={styles.error} role="alert">{loadError}<button className={styles.textButton} type="button" onClick={() => void loadDiary()}>{uk ? "Повторити" : "Retry"}</button></p>}
          {!loadError && loading && <p className={styles.status} role="status">{uk ? "Завантажуємо записи…" : "Loading entries…"}</p>}
          {!loadError && !loading && MEAL_SLOTS.map((slot) => {
            const items = entries.filter((entry) => entry.mealSlot === slot);
            const subtotal = sumOrNull(items.map((entry) => entry.caloriesKcal));
            return (
              <section className={styles.mealGroup} key={slot} aria-labelledby={`meal-${slot}`}>
                <header className={styles.mealHeading}>
                  <h3 id={`meal-${slot}`}>{mealLabel(slot)}</h3>
                  <span>{items.length === 0 ? (uk ? "Немає записів" : "No entries") : <><DisplayValue value={subtotal} locale={intlLocale} unavailableLabel={unavailableLabel} /> {uk ? "ккал" : "kcal"}</>}</span>
                </header>
                {items.length > 0 && <div className={styles.entryList}>{items.map((entry) => (
                  <article className={styles.entry} key={entry.id}>
                    <div className={styles.entryMain}>
                      <strong>{entry.name}</strong>
                      {entry.quick ? <span className={styles.quickTag}>{uk ? "Швидке додавання" : "Quick entry"}</span> : entry.brand && <span>{entry.brand}</span>}
                      {!entry.quick && <small>{entry.portionLabel ? `${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(entry.portionCount ?? 0)} × ${entry.portionLabel} · ` : ""}{new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(entry.amount)} {entry.unit}</small>}
                    </div>
                    <div className={styles.entryEnergy}>
                      <strong><DisplayValue value={entry.caloriesKcal} locale={intlLocale} unavailableLabel={unavailableLabel} /> <small>{uk ? "ккал" : "kcal"}</small></strong>
                      <span>Б <DisplayValue value={entry.proteinG} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /> · Ж <DisplayValue value={entry.fatG} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /> · В <DisplayValue value={entry.carbsG} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></span>
                    </div>
                    <div className={styles.entryActions}>
                      {!entry.quick && <button type="button" onClick={() => editEntry(entry)} aria-label={uk ? `Редагувати ${entry.name}` : `Edit ${entry.name}`}>{uk ? "Змінити" : "Edit"}</button>}
                      <button type="button" className={styles.deleteButton} onClick={() => void deleteEntry(entry)} aria-label={uk ? `Видалити ${entry.name}` : `Delete ${entry.name}`}>{uk ? "Видалити" : "Remove"}</button>
                    </div>
                  </article>
                ))}</div>}
              </section>
            );
          })}
          {!loadError && !loading && hasMissing && <p className={styles.partialNote}>{uk ? "— означає, що показник невідомий; він не входить у повний підсумок." : "— means the value is unknown and isn’t treated as zero."}</p>}
        </section>
      </div>

      {actionError && !editor && !quickOpen && <p className={styles.error} role="alert">{actionError}</p>}

      {editor && (
        <DiaryDialog
          titleId="editor-title"
          title={editor.mode === "edit" ? (uk ? "Редагувати порцію" : "Edit portion") : (uk ? "Продукт і порція" : "Food and portion")}
          description={editor.mode === "edit" ? (uk ? "Змініть кількість, щоб перерахувати показники для цієї порції." : "Change the amount to recalculate this portion’s nutrition.") : (uk ? "Харчова цінність указана на 100 г або 100 мл." : "Nutrition values are per 100 g or 100 ml.")}
          closeLabel={uk ? "Закрити" : "Close"}
          busy={saving}
          onClose={() => setEditor(null)}
        >
          <form className={styles.editorForm} onSubmit={saveEditor}>
            {editor.mode === "edit" ? <div className={styles.editingProduct}><strong>{editor.product.name}</strong>{editor.product.brand && <span>{editor.product.brand}</span>}</div> : <>
            <label>{uk ? "Назва" : "Name"}<input name="name" required maxLength={200} defaultValue={editor.product.name} /></label>
            <label>{uk ? "Марка" : "Brand"}<input name="brand" maxLength={120} defaultValue={editor.product.brand ?? ""} /></label>
            <label>{uk ? "Штрихкод" : "Barcode"}<input name="barcode" inputMode="numeric" defaultValue={editor.product.barcode ?? ""} pattern="\d{8,14}" /></label>
            </>}
            <label>{uk ? "Прийом їжі" : "Meal"}<select name="mealSlot" defaultValue={editor.mealSlot}>{MEAL_SLOTS.map((slot) => <option key={slot} value={slot}>{mealLabel(slot)}</option>)}</select></label>
            {editor.mode === "add" && editor.product.portions && editor.product.portions.length > 0 && (
              <label>{uk ? "Порція" : "Portion"}<select name="portion" value={editor.portion === null ? "" : String(editor.portion)} onChange={(event) => setEditor({ ...editor, portion: event.target.value === "" ? null : Number(event.target.value) })}><option value="">{uk ? "Грамів або мілілітрів" : "Grams or milliliters"}</option>{editor.product.portions.map((portion) => <option key={portion.sortOrder} value={String(portion.sortOrder)}>{`${portion.label} · ${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(portion.amount)} ${editor.product.unit === "g" ? (uk ? "г" : "g") : (uk ? "мл" : "ml")}`}</option>)}</select></label>
            )}
            {editor.mode === "edit" && editor.portionLabel ? (
              <label>{uk ? "Кількість порцій" : "Portions"}<input name="count" type="number" min="0.1" max="1000" step="0.1" required value={editor.amount} onChange={(event) => setEditor({ ...editor, amount: event.target.value })} /></label>
            ) : editor.mode === "add" && editor.portion !== null ? (
              <label>{uk ? "Кількість порцій" : "Portions"}<input key={`count-${editor.portion}`} name="count" type="number" min="0.1" max="1000" step="0.1" required defaultValue="1" /></label>
            ) : (
            <label>{uk ? "Кількість" : "Amount"}<div className={styles.amountInput}><input name="amount" type="number" min="0.1" max="1000000" step="0.1" required value={editor.amount} onChange={(event) => setEditor({ ...editor, amount: event.target.value })} />{editor.mode === "edit" ? <span className={styles.unitReadOnly}>{editor.product.unit === "g" ? (uk ? "грамів" : "grams") : (uk ? "мілілітрів" : "milliliters")}</span> : <select name="unit" defaultValue={editor.product.unit} aria-label={uk ? "Одиниця" : "Unit"}><option value="g">{uk ? "грамів" : "grams"}</option><option value="ml">{uk ? "мілілітрів" : "milliliters"}</option></select>}</div></label>
            )}
            {editor.mode === "add" && <fieldset className={styles.nutrientFields}><legend>{uk ? "На 100 одиниць" : "Per 100 units"}</legend>{statKeys.map((key, index) => <label key={key}>{statLabels[index]} <small>({statUnits[index]})</small><input name={key} type="number" min="0" max="100000" step="any" placeholder="—" defaultValue={editor.product[key] ?? ""} /></label>)}</fieldset>}
            {actionError && <p className={styles.error} role="alert">{actionError}</p>}
            <div className={styles.dialogActions}><button type="button" className={styles.secondaryButton} onClick={() => setEditor(null)} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button><button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? (uk ? "Зберігаємо…" : "Saving…") : (editor.mode === "edit" ? (uk ? "Зберегти порцію" : "Save portion") : (uk ? "Зберегти запис" : "Save entry"))}</button></div>
          </form>
        </DiaryDialog>
      )}

      {quickOpen && (
        <DiaryDialog
          titleId="quick-title"
          title={uk ? "Додати КБЖУ" : "Add macros"}
          description={uk ? "Разове додавання в цей день. Не зберігається як продукт або страва." : "A one-off entry for this day. It is not saved as a food or a dish."}
          closeLabel={uk ? "Закрити" : "Close"}
          busy={saving}
          onClose={() => setQuickOpen(false)}
        >
          <form className={styles.editorForm} onSubmit={saveQuick}>
            <label>{uk ? "Назва" : "Name"}<input name="name" required maxLength={200} placeholder={uk ? "Наприклад, обід у кафе" : "For example, cafe lunch"} /></label>
            <label>{uk ? "Прийом їжі" : "Meal"}<select name="mealSlot" defaultValue={mealSlot}>{MEAL_SLOTS.map((slot) => <option key={slot} value={slot}>{mealLabel(slot)}</option>)}</select></label>
            <fieldset className={styles.nutrientFields}>
              <legend>{uk ? "Весь прийом" : "Whole intake"}</legend>
              {statKeys.map((key, index) => <label key={key}>{statLabels[index]} <small>({statUnits[index]})</small><input name={key} type="number" min="0" max="100000" step="0.1" required /></label>)}
            </fieldset>
            {quickError && <p className={styles.error} role="alert">{quickError}</p>}
            <div className={styles.dialogActions}><button type="button" className={styles.secondaryButton} onClick={() => setQuickOpen(false)} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button><button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? (uk ? "Зберігаємо…" : "Saving…") : (uk ? "Додати в щоденник" : "Add to diary")}</button></div>
          </form>
        </DiaryDialog>
      )}

      {scannerOpen && <BarcodeScanner locale={locale} onClose={() => setScannerOpen(false)} onCode={(code) => { setScannerOpen(false); setBarcode(code); void lookupBarcode(code); }} />}
    </main>
  );
}
