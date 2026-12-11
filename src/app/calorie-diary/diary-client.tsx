"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { BarcodeScanner } from "./scanner";
import styles from "./diary.module.css";

type Nutrients = { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };
type Unit = "g" | "ml";
type Product = Nutrients & { id?: string; name: string; brand: string | null; barcode: string | null; unit: Unit };
type Entry = Nutrients & { id: string | number; date: string; name: string; brand: string | null; barcode: string | null; amount: number; unit: Unit };
type DiaryResponse = { entries: Entry[]; totals: Nutrients };
type ProductsResponse = { products: Product[] };
type Editor = { product: Product; amount: string; mode: "add" | "edit"; entryId?: string | number };

const emptyNutrients: Nutrients = { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null };
const round = (value: number) => Math.round(value * 10) / 10;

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

function ukPlural(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "продуктів";
  if (last === 1) return "продукт";
  if (last >= 2 && last <= 4) return "продукти";
  return "продуктів";
}

function localizedError(error: unknown, uk: boolean): string {
  const message = error instanceof Error ? error.message : "";
  if (/fetch|network/i.test(message)) return uk ? "Не вдалося з’єднатися із сервером. Перевірте мережу й повторіть." : "Could not reach the server. Check your connection and try again.";
  if (message === "unauthorized") return uk ? "Увійдіть в обліковий запис, щоб переглянути щоденник." : "Sign in to view your diary.";
  if (message === "catalog_product_unavailable") return uk ? "Продукт з каталогу більше недоступний. Знайдіть його ще раз." : "That catalog product is no longer available. Search for it again.";
  return message || (uk ? "Не вдалося виконати запит." : "The request could not be completed.");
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
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [partial, setPartial] = useState(false);
  const loadSequence = useRef(0);
  const searchSequence = useRef(0);
  const barcodeSequence = useRef(0);
  const barcodeController = useRef<AbortController | null>(null);
  const actionKeys = useRef(new Map<string, { signature: string; key: string }>());
  const editorDialogRef = useRef<HTMLElement>(null);
  const hasMissing = useMemo(() => entries.some((entry) => [entry.caloriesKcal, entry.proteinG, entry.fatG, entry.carbsG].some((value) => value === null)), [entries]);
  const editorOpen = editor !== null;

  const loadDiary = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setLoadError("");
    setEntries([]);
    setTotals(emptyNutrients);
    setPartial(false);
    try {
      const body = await responseJson<DiaryResponse>(await fetch(`/api/v1/calorie-diary?date=${encodeURIComponent(date)}`, { cache: "no-store" }));
      if (sequence !== loadSequence.current) return;
      setEntries(Array.isArray(body.entries) ? body.entries : []);
      setTotals(body.totals ?? emptyNutrients);
      setPartial((body.entries ?? []).some((entry) => [entry.caloriesKcal, entry.proteinG, entry.fatG, entry.carbsG].some((value) => value === null)));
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
    if (editorOpen) editorDialogRef.current?.querySelector<HTMLElement>("button, input, select")?.focus();
  }, [editorOpen]);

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
    setEditor({ product, amount: "100", mode: "add" });
  }, []);

  const lookupBarcode = useCallback(async (value: string) => {
    const code = value.trim();
    if (!/^\d{8,14}$/.test(code)) {
      setSearchError(uk ? "Введіть 8–14 цифр штрихкоду." : "Enter an 8–14 digit barcode.");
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

  function submitBarcode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void lookupBarcode(barcode);
  }

  function createManualProduct() {
    const name = query.trim();
    setActionError("");
    setEditor({ product: { name, brand: null, barcode: barcode || null, unit: "g", ...emptyNutrients }, amount: "100", mode: "add" });
  }

  function editEntry(entry: Entry) {
    setActionError("");
    setEditor({ product: { name: entry.name, brand: entry.brand, barcode: entry.barcode, unit: entry.unit, ...emptyNutrients }, amount: String(entry.amount), mode: "edit", entryId: entry.id });
  }

  async function saveEditor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const data = new FormData(event.currentTarget);
    const amount = Number(String(data.get("amount") ?? "").replace(",", "."));
    if (editor.mode === "edit" && editor.entryId) {
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
        setActionError(uk ? "Кількість має бути більшою за нуль." : "Amount must be greater than zero.");
        return;
      }
      setSaving(true); setActionError("");
      try {
        await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(editor.entryId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount }) }));
        setEditor(null);
        await loadDiary();
      } catch (error) { setActionError(localizedError(error, uk)); }
      finally { setSaving(false); }
      return;
    }
    const name = String(data.get("name") ?? "").trim();
    const brand = String(data.get("brand") ?? "").trim() || null;
    const code = String(data.get("barcode") ?? "").trim() || null;
    const unit = String(data.get("unit")) as Unit;
    const readNutrient = (key: string) => {
      const raw = String(data.get(key) ?? "").trim();
      if (raw === "") return null;
      const value = Number(raw.replace(",", "."));
      return Number.isFinite(value) && value >= 0 && value <= 100_000 ? round(value) : NaN;
    };
    const nutrients = { caloriesKcal: readNutrient("caloriesKcal"), proteinG: readNutrient("proteinG"), fatG: readNutrient("fatG"), carbsG: readNutrient("carbsG") };
    if (!name || !["g", "ml"].includes(unit) || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000 || Object.values(nutrients).some((value) => typeof value === "number" && !Number.isFinite(value)) || (code !== null && !/^\d{8,14}$/.test(code))) {
      setActionError(uk ? "Перевірте назву, штрихкод і числові значення. Кількість має бути більшою за нуль." : "Check the name, barcode, and numeric values. Amount must be greater than zero.");
      return;
    }
    setSaving(true); setActionError("");
    try {
      const entryBody = {
        date, name, brand, barcode: code, amount, unit, basisAmount: 100 as const,
        catalogProductId: editor.product.id && (
          name !== editor.product.name
          || brand !== editor.product.brand
          || code !== editor.product.barcode
          || unit !== editor.product.unit
          || statKeys.some((key) => nutrients[key] !== editor.product[key])
        ) ? null : editor.product.id ?? null,
        ...nutrients,
      };
      const signature = JSON.stringify(entryBody);
      const previousKey = actionKeys.current.get("entry-create");
      const key = previousKey?.signature === signature ? previousKey.key : crypto.randomUUID();
      actionKeys.current.set("entry-create", { signature, key });
      await responseJson(await fetch("/api/v1/calorie-diary", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(entryBody) }));
      actionKeys.current.delete("entry-create");
      setEditor(null);
      await loadDiary();
    } catch (error) { setActionError(localizedError(error, uk)); }
    finally { setSaving(false); }
  }

  async function deleteEntry(entry: Entry) {
    if (!window.confirm(uk ? `Видалити «${entry.name}» з цього дня?` : `Remove “${entry.name}” from this day?`)) return;
    setActionError("");
    try {
      await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(entry.id)}`, { method: "DELETE" }));
      await loadDiary();
    } catch (error) { setActionError(localizedError(error, uk)); }
  }

  const statLabels = uk ? ["Калорії", "Білки", "Жири", "Вуглеводи"] : ["Calories", "Protein", "Fat", "Carbs"];
  const statKeys: Array<keyof Nutrients> = ["caloriesKcal", "proteinG", "fatG", "carbsG"];
  const statUnits = uk ? ["ккал", "г", "г", "г"] : ["kcal", "g", "g", "g"];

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
          {statKeys.map((key, index) => <div className={styles.metric} data-primary={index === 0 || undefined} key={key}><span>{statLabels[index]}</span><strong><DisplayValue value={totals[key]} digits={key === "caloriesKcal" ? 0 : 1} locale={intlLocale} unavailableLabel={uk ? "Немає даних" : "Not available"} /></strong><small>{statUnits[index]}</small></div>)}
        </div>
        {partial && <p className={styles.partialNote} role="status">{uk ? "Підсумок неповний: принаймні для одного продукту немає всіх показників." : "Partial total: one or more products have missing nutrition values."}</p>}
      </section>

      <div className={styles.content} id="diary-content">
        <section className={styles.searchPanel} aria-labelledby="food-search-title">
          <div className={styles.sectionHeading}><div><h2 id="food-search-title">{uk ? "Додати продукт" : "Add food"}</h2><p>{uk ? "Знайдіть за назвою або штрихкодом." : "Search by name or barcode."}</p></div></div>
          <label className={styles.fieldLabel} htmlFor="food-search">{uk ? "Назва продукту" : "Food name"}</label>
          <div className={styles.searchRow}><input id="food-search" type="search" value={query} onChange={(event) => { const next = event.target.value; cancelBarcodeLookup(); setQuery(next); setBarcode(""); setCatalogMiss(false); setSearchError(""); setProducts([]); setSearching(next.trim().length >= 2); }} placeholder={uk ? "Наприклад, вівсяне молоко" : "For example, oat milk"} autoComplete="off" /><button className={styles.secondaryButton} type="button" onClick={() => setScannerOpen(true)}>{uk ? "Сканувати" : "Scan barcode"}</button></div>
          <form className={styles.barcodeRow} onSubmit={submitBarcode}><label htmlFor="barcode-entry">{uk ? "Або введіть штрихкод" : "Or enter barcode"}</label><div><input id="barcode-entry" inputMode="numeric" value={barcode} onChange={(event) => { cancelBarcodeLookup(); searchSequence.current += 1; setBarcode(event.target.value.replace(/\D/g, "").slice(0, 14)); setCatalogMiss(false); setSearchError(""); setProducts([]); setSearching(false); }} placeholder="EAN / UPC" /><button className={styles.secondaryButton} type="submit" disabled={searching}>{uk ? "Знайти" : "Look up"}</button></div></form>
          {searching && <p className={styles.status} role="status">{uk ? "Шукаємо…" : "Searching…"}</p>}
          {searchError && <p className={styles.error} role="alert">{searchError}</p>}
          {products.length > 0 && <ul className={styles.productList}>{products.map((product, index) => <li key={product.id ?? `${product.name}-${product.barcode ?? index}`}><div className={styles.productText}><strong>{product.name}</strong>{product.brand && <span>{product.brand}</span>}<small>{product.caloriesKcal === null ? (uk ? "Калорійність не вказана" : "Calories unavailable") : `${product.caloriesKcal} ${uk ? "ккал" : "kcal"} / 100 ${product.unit}`}</small></div><button className={styles.addButton} type="button" onClick={() => startAdd(product)}>{uk ? "Додати" : "Add"}</button></li>)}</ul>}
          {!searching && (query.trim().length >= 2 || catalogMiss) && products.length === 0 && <div className={styles.noResults}><p>{uk ? "Не знайшли потрібного продукту?" : "Couldn’t find the food?"}</p><button className={styles.textButton} type="button" onClick={createManualProduct}>{uk ? "Внести вручну" : "Enter it manually"}</button></div>}
        </section>

        <section className={styles.entriesPanel} aria-labelledby="entries-title" aria-busy={loading}>
          <div className={styles.sectionHeading}><div><h2 id="entries-title">{uk ? "Записи дня" : "Day entries"}</h2><p>{uk ? `${entries.length} ${ukPlural(entries.length)}` : `${entries.length} ${entries.length === 1 ? "item" : "items"}`}</p></div></div>
          {loadError && <p className={styles.error} role="alert">{loadError}<button className={styles.textButton} type="button" onClick={() => void loadDiary()}>{uk ? "Повторити" : "Retry"}</button></p>}
          {!loadError && loading && <p className={styles.status} role="status">{uk ? "Завантажуємо записи…" : "Loading entries…"}</p>}
          {!loadError && !loading && entries.length === 0 && <div className={styles.empty}><span className={styles.emptyMark}>○</span><strong>{uk ? "Поки немає записів" : "No entries yet"}</strong><p>{uk ? "Знайдіть продукт або внесіть його вручну, щоб почати." : "Search for a food or enter one manually to get started."}</p></div>}
          {entries.length > 0 && <><div className={styles.entryList}>{entries.map((entry) => <article className={styles.entry} key={entry.id}><div className={styles.entryMain}><strong>{entry.name}</strong>{entry.brand && <span>{entry.brand}</span>}<small>{new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(entry.amount)} {entry.unit}</small></div><div className={styles.entryEnergy}><strong><DisplayValue value={entry.caloriesKcal} locale={intlLocale} unavailableLabel={uk ? "Немає даних" : "Not available"} /> <small>{uk ? "ккал" : "kcal"}</small></strong><span>Б <DisplayValue value={entry.proteinG} digits={1} locale={intlLocale} unavailableLabel={uk ? "Немає даних" : "Not available"} /> · Ж <DisplayValue value={entry.fatG} digits={1} locale={intlLocale} unavailableLabel={uk ? "Немає даних" : "Not available"} /> · В <DisplayValue value={entry.carbsG} digits={1} locale={intlLocale} unavailableLabel={uk ? "Немає даних" : "Not available"} /></span></div><div className={styles.entryActions}><button type="button" onClick={() => editEntry(entry)} aria-label={uk ? `Редагувати ${entry.name}` : `Edit ${entry.name}`}>{uk ? "Змінити" : "Edit"}</button><button type="button" className={styles.deleteButton} onClick={() => void deleteEntry(entry)} aria-label={uk ? `Видалити ${entry.name}` : `Delete ${entry.name}`}>{uk ? "Видалити" : "Remove"}</button></div></article>)}</div>{hasMissing && <p className={styles.partialNote}>{uk ? "— означає, що показник невідомий; він не входить у повний підсумок." : "— means the value is unknown and isn’t treated as zero."}</p>}</>}
        </section>
      </div>

      {actionError && !editor && <p className={styles.error} role="alert">{actionError}</p>}
      {editor && <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setEditor(null); }}><section ref={editorDialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="editor-title" onKeyDown={(event) => { if (event.key === "Escape" && !saving) setEditor(null); if (event.key === "Tab") { const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled)")); const first = controls[0]; const last = controls.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } }}><div className={styles.dialogHeader}><div><h2 id="editor-title">{editor.mode === "edit" ? (uk ? "Редагувати порцію" : "Edit portion") : (uk ? "Продукт і порція" : "Food and portion")}</h2><p>{editor.mode === "edit" ? (uk ? "Змініть кількість, щоб перерахувати показники для цієї порції." : "Change the amount to recalculate this portion’s nutrition.") : (uk ? "Харчова цінність указана на 100 г або 100 мл." : "Nutrition values are per 100 g or 100 ml.")}</p></div><button type="button" className={styles.closeButton} onClick={() => setEditor(null)} disabled={saving} aria-label={uk ? "Закрити" : "Close"}>×</button></div>
        <form className={styles.editorForm} onSubmit={saveEditor}>
          {editor.mode === "edit" ? <div className={styles.editingProduct}><strong>{editor.product.name}</strong>{editor.product.brand && <span>{editor.product.brand}</span>}<p>{uk ? "Змініть кількість, щоб перерахувати показники для порції." : "Change the amount to recalculate this portion’s nutrition."}</p></div> : <>
          <label>{uk ? "Назва" : "Name"}<input name="name" required maxLength={200} defaultValue={editor.product.name} /></label>
          <label>{uk ? "Марка" : "Brand"}<input name="brand" maxLength={120} defaultValue={editor.product.brand ?? ""} /></label>
          <label>{uk ? "Штрихкод" : "Barcode"}<input name="barcode" inputMode="numeric" defaultValue={editor.product.barcode ?? ""} pattern="\d{8,14}" /></label>
          </>}
          <label>{uk ? "Кількість" : "Amount"}<div className={styles.amountInput}><input name="amount" type="number" min="0.1" max="1000000" step="0.1" required value={editor.amount} onChange={(event) => setEditor({ ...editor, amount: event.target.value })} />{editor.mode === "edit" ? <span className={styles.unitReadOnly}>{editor.product.unit === "g" ? (uk ? "грамів" : "grams") : (uk ? "мілілітрів" : "milliliters")}</span> : <select name="unit" defaultValue={editor.product.unit} aria-label={uk ? "Одиниця" : "Unit"}><option value="g">{uk ? "грамів" : "grams"}</option><option value="ml">{uk ? "мілілітрів" : "milliliters"}</option></select>}</div></label>
          {editor.mode === "add" && <fieldset className={styles.nutrientFields}><legend>{uk ? "На 100 одиниць" : "Per 100 units"}</legend>{statKeys.map((key, index) => <label key={key}>{statLabels[index]} <small>({statUnits[index]})</small><input name={key} type="number" min="0" max="100000" step="0.1" placeholder="—" defaultValue={editor.product[key] ?? ""} /></label>)}</fieldset>}
          {actionError && <p className={styles.error} role="alert">{actionError}</p>}
          <div className={styles.dialogActions}><button type="button" className={styles.secondaryButton} onClick={() => setEditor(null)} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button><button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? (uk ? "Зберігаємо…" : "Saving…") : (editor.mode === "edit" ? (uk ? "Зберегти порцію" : "Save portion") : (uk ? "Зберегти запис" : "Save entry"))}</button></div>
        </form></section></div>}
      {scannerOpen && <BarcodeScanner locale={locale} onClose={() => setScannerOpen(false)} onCode={(code) => { setScannerOpen(false); setBarcode(code); void lookupBarcode(code); }} />}
    </main>
  );
}
