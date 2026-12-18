"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import { MEAL_SLOTS, MEAL_SLOT_LABELS, type MealSlot } from "@/modules/calorie-diary/meal-slots";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { fibreCoverage } from "@/modules/calorie-diary/calorie-diary.totals";
import { displayFoodName } from "@/modules/food-catalog/food-name-ua";
import { DayCalendar } from "./diary-calendar";
import { FibreInline, FibreSummary, useFibrePreference } from "./diary-fibre";
import { EntryRow } from "./diary-entry-row";
import { FoodSearchDialog, productKey, type SearchMemory } from "./diary-food-search";
import { localizePortionLabel } from "@/modules/food-catalog/portion-units";
import { NewProductDialog } from "./diary-new-product";
import { type ActivityResponse, type DayTotals, type StreakState, BarcodeIcon, DiaryDialog, type DiaryResponse, DisplayValue, type Editor, emptyNutrients, type Entry, gramsFor, Icon, ICON_BOLT, ICON_CALENDAR, ICON_PLUS, ICON_SEARCH, localizedError, macroColorKey, statFieldColor, type MacroKey, numberOf, type Nutrients, nutrientsOf, nutrientTextOf, parseNutrient, placeCaretAtEnd, prefillFromLastEntry, type Product, ProductDetails, ProductFacts, readNutrient, responseJson, sanitizeAmountText, scaleNutrients, statKeys, sumOrNull, targetKeyFor, type Targets, ukPlural, type Unit, VerifiedMark, AiMarkFor } from "./diary-shared";
import { StreakBadge } from "./diary-streak";
import styles from "./diary.module.css";
import { isUnit, UNITS, unitBasis, unitLabel, unitName } from "./diary-shared";

export function CalorieDiaryClient() {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const [date, setDate] = useState(() => todayInCalendarTimeZone());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [totals, setTotals] = useState<DayTotals>(emptyNutrients);
  const fibre = useFibrePreference();
  const [targets, setTargets] = useState<Targets | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [mealSlot, setMealSlot] = useState<MealSlot>("breakfast");
  const [search, setSearch] = useState<{ startScanning: boolean } | null>(null);
  // The last search of this visit; kept while a picked food is being logged, so going back needs no new search.
  const [searchMemory, setSearchMemory] = useState<SearchMemory | null>(null);
  const rememberSearch = useCallback((state: SearchMemory) => setSearchMemory(state), []);
  const [newProduct, setNewProduct] = useState<{ name: string; barcode: string | null } | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickError, setQuickError] = useState("");
  // The product saved from search: its plus flashes into a check. Cleared once the flash has played.
  const [addFlash, setAddFlash] = useState<{ key: string; token: number } | null>(null);
  const pickedKey = useRef<string | null>(null);
  const flashCount = useRef(0);
  useEffect(() => {
    if (!addFlash) return;
    const timer = window.setTimeout(() => setAddFlash(null), 1000);
    return () => window.clearTimeout(timer);
  }, [addFlash]);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [openSwipeId, setOpenSwipeId] = useState<string | number | null>(null);
  const [streak, setStreak] = useState(0);
  const [streakState, setStreakState] = useState<StreakState>("none");
  const [idleDays, setIdleDays] = useState<number | null>(null);
  const [loggedDays, setLoggedDays] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(() => todayInCalendarTimeZone().slice(0, 7));
  const [calendarLoading, setCalendarLoading] = useState(false);
  const loadSequence = useRef(0);
  const activitySequence = useRef(0);
  const calendarMonthRef = useRef(calendarMonth);
  const pickerRef = useRef<HTMLDivElement>(null);
  const dateButtonRef = useRef<HTMLButtonElement>(null);
  const actionKeys = useRef(new Map<string, { signature: string; key: string }>());
  const hasMissing = useMemo(() => entries.some((entry) => [entry.caloriesKcal, entry.proteinG, entry.fatG, entry.carbsG].some((value) => value === null)), [entries]);

  // Loading a date from scratch clears the list. A reload after an add, edit or delete (inPlace) keeps the rows and totals
  // on screen until the new ones arrive, so the page keeps its height and scroll position.
  const loadDiary = useCallback(async (inPlace = false) => {
    const sequence = ++loadSequence.current;
    if (!inPlace) {
      setLoading(true);
      setEntries([]);
      setTotals(emptyNutrients);
    }
    setLoadError("");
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

  // Streak and the days with entries in the shown calendar month. A failed refresh keeps the last values.
  const loadActivity = useCallback(async (month: string) => {
    const sequence = ++activitySequence.current;
    setCalendarLoading(true);
    const [year, monthNumber] = month.split("-").map(Number) as [number, number];
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    try {
      const body = await responseJson<ActivityResponse>(await fetch(`/api/v1/calorie-diary/activity?today=${todayInCalendarTimeZone()}&from=${month}-01&to=${month}-${String(lastDay).padStart(2, "0")}`, { cache: "no-store" }));
      if (sequence !== activitySequence.current) return;
      setStreak(body.streak);
      setStreakState(body.streakState);
      setIdleDays(body.daysSinceLastEntry);
      setLoggedDays(new Set(body.days));
    } catch {
      // The streak and the calendar marks are extras: the diary itself does not depend on them.
    } finally {
      if (sequence === activitySequence.current) setCalendarLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadActivity(calendarMonth), 0);
    return () => window.clearTimeout(timer);
  }, [calendarMonth, loadActivity]);

  // Daily goal from the profile. Without it the totals still show, just without "of goal".
  useEffect(() => {
    const controller = new AbortController();
    async function loadTargets() {
      try {
        const body = await responseJson<{ targets?: Targets }>(await fetch("/api/v1/profile/nutrition-goals", { cache: "no-store", signal: controller.signal }));
        if (!controller.signal.aborted) setTargets(body.targets ?? null);
      } catch {
        if (!controller.signal.aborted) setTargets(null);
      }
    }
    void loadTargets();
    return () => controller.abort();
  }, []);

  // Close the calendar on an outside click or Escape.
  useEffect(() => {
    if (!calendarOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setCalendarOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setCalendarOpen(false);
        dateButtonRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [calendarOpen]);

  // After a change the day and the calendar marks are reloaded together.
  async function refreshDay() {
    await loadDiary(true);
    void loadActivity(calendarMonthRef.current);
  }

  function showCalendarMonth(month: string) {
    calendarMonthRef.current = month;
    setCalendarMonth(month);
  }

  function toggleCalendar() {
    if (calendarOpen) {
      setCalendarOpen(false);
      return;
    }
    showCalendarMonth(date.slice(0, 7));
    setCalendarOpen(true);
  }

  function pickDate(iso: string) {
    setDate(iso);
    setCalendarOpen(false);
    dateButtonRef.current?.focus();
  }

  function openSearch(meal: MealSlot, startScanning = false) {
    setActionError("");
    setSearchMemory(null);
    setOpenSwipeId(null);
    setMealSlot(meal);
    setSearch({ startScanning });
  }

  const fibreText = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));

  function startAdd(product: Product, fromSearch = false) {
    pickedKey.current = productKey(product);
    setSearch(null);
    setNewProduct(null);
    setActionError("");
    // Only a recent food carries its last entry; a food from a search starts at the default amount.
    const prefill = prefillFromLastEntry(product);
    setEditor({ mode: "add", product, mealSlot, portion: prefill?.portion ?? null, amount: prefill?.amount ?? String(unitBasis(product.unit)), per100: nutrientTextOf(product), fibre: fibreText(product.fibreG), fromSearch });
  }

  function backToSearch() {
    setEditor(null);
    setActionError("");
    setSearch({ startScanning: false });
  }

  // One barcode, one product: a product with a barcode is corrected in place (the fix is visible to everyone who scans it).
  // A product without a barcode is copied into an editable product of the user's own.
  function startCustom() {
    setEditor((previous) => {
      if (!previous) return previous;
      const { id, name, brand, barcode, unit, caloriesKcal, proteinG, fatG, carbsG } = previous.product;
      const correct = Boolean(id && barcode);
      const product = correct
        ? { id, name, brand, barcode, unit, caloriesKcal, proteinG, fatG, carbsG }
        : { name, brand, barcode: null, unit, caloriesKcal, proteinG, fatG, carbsG };
      return { ...previous, custom: true, correct, original: previous.product, portion: null, amount: previous.portion === null ? previous.amount : "100", product };
    });
  }

  function cancelCustom() {
    setEditor((previous) => previous && previous.original ? { ...previous, custom: false, correct: false, product: previous.original, per100: nutrientTextOf(previous.original), fibre: fibreText(previous.original.fibreG), original: undefined } : previous);
  }

  function editEntry(entry: Entry) {
    setActionError("");
    setOpenSwipeId(null);
    setEditor({
      mode: "edit",
      entryId: entry.id,
      mealSlot: entry.mealSlot,
      quick: entry.quick,
      portion: null,
      portionLabel: entry.portionLabel,
      portionGrams: entry.portionCount ? entry.amount / entry.portionCount : undefined,
      product: { name: entry.name, brand: entry.brand, barcode: entry.barcode, unit: entry.unit, ...entry.per100, fibreUntracked: entry.fibreUntracked ?? true },
      amount: entry.quick ? "100" : String(entry.portionCount ?? entry.amount),
      per100: nutrientTextOf(entry.per100),
      fibre: fibreText(entry.per100.fibreG),
    });
    if (!entry.quick) void loadEntryPortions(entry);
  }

  // The catalog portions the entry can switch to. Keep a removed stored portion available as an option for this snapshot.
  async function loadEntryPortions(entry: Entry) {
    try {
      const response = await fetch(`/api/v1/calorie-diary/${encodeURIComponent(String(entry.id))}/portions`, { cache: "no-store" });
      if (!response.ok) return;
      const body = await response.json() as { portions: NonNullable<Product["portions"]> };
      setEditor((previous) => {
        if (!previous || previous.mode !== "edit" || previous.entryId !== entry.id || previous.quick) return previous;
        const matched = previous.portionLabel ? body.portions.find((portion) => portion.label === previous.portionLabel) : undefined;
        const stored = previous.portionLabel && !matched && previous.portionGrams
          ? [{ sortOrder: -1, label: previous.portionLabel, amount: previous.portionGrams }]
          : [];
        const portions = [...stored, ...body.portions];
        return { ...previous, product: { ...previous.product, portions }, portion: matched?.sortOrder ?? (stored.length ? -1 : null) };
      });
    } catch {
      // On a failed list request, keep the stored portion and still allow a switch back to grams.
      setEditor((previous) => {
        if (!previous || previous.mode !== "edit" || previous.entryId !== entry.id || previous.quick) return previous;
        const portions = previous.portionLabel && previous.portionGrams
          ? [{ sortOrder: -1, label: previous.portionLabel, amount: previous.portionGrams }]
          : [];
        return { ...previous, product: { ...previous.product, portions }, portion: portions.length ? -1 : null };
      });
    }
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
    const typed = numberOf(editor.amount);
    if (editor.mode === "edit" && editor.entryId !== undefined && editor.quick) {
      const quickName = String(data.get("name") ?? "").trim();
      const quick = {
        caloriesKcal: readNutrient(editor.per100.caloriesKcal),
        proteinG: readNutrient(editor.per100.proteinG),
        fatG: readNutrient(editor.per100.fatG),
        carbsG: readNutrient(editor.per100.carbsG),
      };
      const quickValid = Object.values(quick).every((read) => read.ok && read.value !== null);
      if (!quickName || !quickValid) {
        setActionError(uk ? "Введіть назву і всі чотири значення (від 0)." : "Enter a name and all four values (0 or more).");
        return;
      }
      // Fibre is optional: empty is unknown, 0 is a stated zero. It is only sent while the profile tracks it.
      const quickFibre = readNutrient(editor.fibre ?? "");
      if (fibre.tracking && !quickFibre.ok) {
        setActionError(uk ? "Клітковина має бути числом від 0 або порожньою." : "Fibre must be a number from 0, or empty.");
        return;
      }
      setSaving(true); setActionError("");
      try {
        await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(editor.entryId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: quickName, caloriesKcal: quick.caloriesKcal.value, proteinG: quick.proteinG.value, fatG: quick.fatG.value, carbsG: quick.carbsG.value, ...(fibre.tracking ? { fibreG: quickFibre.value } : {}), mealSlot: selectedMeal }) }));
        setEditor(null);
        await refreshDay();
      } catch (error) { setActionError(localizedError(error, uk)); }
      finally { setSaving(false); }
      return;
    }
    if (editor.mode === "edit" && editor.entryId !== undefined) {
      const wasPortion = Boolean(editor.portionLabel);
      // The measure the user picked. Without a loaded list, the entry keeps the measure it has (count-only or grams).
      const chosen = editor.product.portions && editor.portion !== null ? editor.product.portions.find((portion) => portion.sortOrder === editor.portion) : undefined;
      const change: { portionCount: number } | { amount: number } | { portion: { sortOrder: number; count: number } } | { portion: null; amount: number } =
        editor.product.portions === undefined
          ? (wasPortion ? { portionCount: typed ?? 0 } : { amount: typed ?? 0 })
          : chosen
            ? (wasPortion && chosen.label === editor.portionLabel ? { portionCount: typed ?? 0 } : { portion: { sortOrder: chosen.sortOrder, count: typed ?? 0 } })
            : (wasPortion ? { portion: null, amount: typed ?? 0 } : { amount: typed ?? 0 });
      const portionMeasure = ("portion" in change && change.portion !== null) || "portionCount" in change;
      if (typed === null || typed <= 0 || typed > (portionMeasure ? 1000 : 1_000_000)) {
        setActionError(portionMeasure
          ? (uk ? "Кількість порцій має бути більшою за нуль." : "Portion count must be greater than zero.")
          : (uk ? "Кількість має бути більшою за нуль." : "Amount must be greater than zero."));
        return;
      }
      setSaving(true); setActionError("");
      try {
        await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(editor.entryId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...change, mealSlot: selectedMeal }) }));
        setEditor(null);
        await refreshDay();
      } catch (error) { setActionError(localizedError(error, uk)); }
      finally { setSaving(false); }
      return;
    }
    const selectedPortion = editor.portion === null ? null : editor.product.portions?.find((portion) => portion.sortOrder === editor.portion) ?? null;
    // A picked database food is only logged: its name, brand, barcode and unit stay as they are. A personal copy edits them.
    const name = editor.custom ? String(data.get("name") ?? "").trim() : editor.product.name;
    const brand = editor.custom ? String(data.get("brand") ?? "").trim() || null : editor.product.brand;
    const code = editor.custom && !editor.correct ? null : editor.product.barcode;
    const unit = editor.product.unit as Unit;
    const reads = {
      caloriesKcal: readNutrient(editor.per100.caloriesKcal),
      proteinG: readNutrient(editor.per100.proteinG),
      fatG: readNutrient(editor.per100.fatG),
      carbsG: readNutrient(editor.per100.carbsG),
    };
    const nutrients: Nutrients = { caloriesKcal: reads.caloriesKcal.value, proteinG: reads.proteinG.value, fatG: reads.fatG.value, carbsG: reads.carbsG.value };
    const fibreRead = readNutrient(editor.fibre ?? "");
    const nutrientsValid = Object.values(reads).every((read) => read.ok) && (!fibre.tracking || fibreRead.ok);
    const sized = typed !== null && typed > 0 && typed <= (selectedPortion ? 1000 : 1_000_000);
    if (typed === null || !name || !isUnit(unit) || !sized || !nutrientsValid || (code !== null && !/^\d{8,14}$/.test(code))) {
      setActionError(uk ? "Перевірте назву, штрихкод і числові значення. Кількість має бути більшою за нуль." : "Check the name, barcode, and numeric values. Amount must be greater than zero.");
      return;
    }
    const unchanged = name === editor.product.name && brand === editor.product.brand && code === editor.product.barcode && unit === editor.product.unit && statKeys.every((key) => nutrients[key] === editor.product[key]);
    const catalogProductId = editor.correct ? editor.product.id ?? null : !editor.custom && editor.product.id && unchanged ? editor.product.id : null;
    if (selectedPortion && !catalogProductId) {
      setActionError(uk ? "Щоб записати порцію, не змінюйте назву, марку, штрихкод і показники продукту." : "To log a portion, keep the product name, brand, barcode and nutrition as they are.");
      return;
    }
    if (editor.correct && editor.product.id) {
      const values = { name, brand, ...(nutrients as Record<(typeof statKeys)[number], number>), ...(fibre.tracking ? { fibreG: fibreRead.value } : {}) };
      setSaving(true); setActionError("");
      try {
        await responseJson(await fetch(`/api/v1/food-catalog/${encodeURIComponent(editor.product.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(values) }));
      } catch (error) { setActionError(localizedError(error, uk)); setSaving(false); return; }
      setSaving(false);
    }
    // For a catalog product the server takes fibre from the catalog row; a new product of the user's own carries what was typed.
    const base = { date, name, brand, barcode: code, unit, basisAmount: unitBasis(unit), mealSlot: selectedMeal as MealSlot, catalogProductId, ...nutrients, ...(fibre.tracking && !catalogProductId ? { fibreG: fibreRead.value } : {}) };
    // A portion entry sends its position and count only; the server takes the amount from the catalog.
    const entryBody = selectedPortion ? { ...base, portion: { position: selectedPortion.sortOrder, count: typed } } : { ...base, amount: typed };
    const signature = JSON.stringify(entryBody);
    const previousKey = actionKeys.current.get("entry-create");
    const key = previousKey?.signature === signature ? previousKey.key : crypto.randomUUID();
    actionKeys.current.set("entry-create", { signature, key });
    setSaving(true); setActionError("");
    try {
      await responseJson(await fetch("/api/v1/calorie-diary", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(entryBody) }));
      actionKeys.current.delete("entry-create");
      // A food picked from search goes back to that search, so the next one is a tap away and the meal stays the same.
      setEditor(null);
      if (editor.fromSearch) {
        setSearch({ startScanning: false });
        if (pickedKey.current) setAddFlash({ key: pickedKey.current, token: ++flashCount.current });
      }
      await refreshDay();
    } catch (error) { setActionError(localizedError(error, uk)); }
    finally { setSaving(false); }
  }

  async function saveQuick(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const selectedMeal = String(data.get("mealSlot") ?? mealSlot);
    const values = { caloriesKcal: parseNutrient(data.get("caloriesKcal")), proteinG: parseNutrient(data.get("proteinG")), fatG: parseNutrient(data.get("fatG")), carbsG: parseNutrient(data.get("carbsG")) };
    const fibreRead = readNutrient(String(data.get("fibreG") ?? ""));
    if (fibre.tracking && !fibreRead.ok) {
      setQuickError(uk ? "Клітковина має бути числом від 0 або порожньою." : "Fibre must be a number from 0, or empty.");
      return;
    }
    if (!name || !MEAL_SLOTS.includes(selectedMeal as MealSlot) || Object.values(values).some((value) => value === null)) {
      setQuickError(uk ? "Введіть назву і числа від 0 до 100 000." : "Enter a name and numbers from 0 to 100,000.");
      return;
    }
    const body = { date, name, mealSlot: selectedMeal as MealSlot, ...values, ...(fibre.tracking && fibreRead.value !== null ? { fibreG: fibreRead.value } : {}) };
    const signature = JSON.stringify(body);
    const previousKey = actionKeys.current.get("quick-create");
    const key = previousKey?.signature === signature ? previousKey.key : crypto.randomUUID();
    actionKeys.current.set("quick-create", { signature, key });
    setSaving(true); setQuickError("");
    try {
      await responseJson(await fetch("/api/v1/calorie-diary/quick", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) }));
      actionKeys.current.delete("quick-create");
      // The dialog stays open for the next intake: the fields clear, the meal stays, and the cursor goes to the name.
      const mealField = form.elements.namedItem("mealSlot") as HTMLSelectElement | null;
      form.reset();
      if (mealField) mealField.value = selectedMeal;
      (form.elements.namedItem("name") as HTMLInputElement | null)?.focus();
      await refreshDay();
    } catch (error) { setQuickError(localizedError(error, uk)); }
    finally { setSaving(false); }
  }

  async function deleteEntry(entry: Entry) {
    const confirmed = window.confirm(uk ? `Видалити «${entry.name}» з цього дня?` : `Remove “${entry.name}” from this day?`);
    if (!confirmed) return;
    setActionError("");
    setOpenSwipeId(null);
    try {
      await responseJson(await fetch(`/api/v1/calorie-diary/${encodeURIComponent(entry.id)}`, { method: "DELETE" }));
      await refreshDay();
    } catch (error) { setActionError(localizedError(error, uk)); }
  }

  const statLabels = uk ? ["Калорії", "Білки", "Жири", "Вуглеводи"] : ["Calories", "Protein", "Fat", "Carbs"];
  const statUnits = uk ? ["ккал", "г", "г", "г"] : ["kcal", "g", "g", "g"];
  const unavailableLabel = uk ? "Немає даних" : "Not available";
  const mealLabel = (slot: MealSlot) => MEAL_SLOT_LABELS[slot][uk ? 0 : 1];
  const format = (value: number, digits: number) => new Intl.NumberFormat(intlLocale, { maximumFractionDigits: digits }).format(value);
  const goalNote = (value: number | null, target: number, digits: number) => {
    if (value === null) return unavailableLabel;
    const remaining = target - value;
    if (remaining >= 0) return uk ? `Залишилось ${format(remaining, digits)}` : `${format(remaining, digits)} left`;
    return uk ? `Понад ціль на ${format(-remaining, digits)}` : `${format(-remaining, digits)} over goal`;
  };
  const goalSet = targets?.calorieKcal !== null && targets?.calorieKcal !== undefined;
  const dateText = new Intl.DateTimeFormat(intlLocale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));

  // Live preview: the nutrition the editor would save for the amount typed right now.
  const editorGrams = editor ? gramsFor(editor) : null;
  const editorPer100 = editor ? nutrientsOf(editor.per100) : null;
  const editorTotals = editor && editorPer100 ? scaleNutrients(editorPer100, editorGrams, unitBasis(editor.product.unit)) : null;
  const editorUnit = editor ? unitLabel(editor.product.unit, uk) : "";
  const editorFibrePer100 = editor ? readNutrient(editor.fibre ?? "").value : null;
  const editorFibre = editorFibrePer100 === null || editorGrams === null || !editor ? null : editorFibrePer100 * editorGrams / unitBasis(editor.product.unit);
  const dayFibre = fibreCoverage(entries);

  return (
    <main className={styles.page}>
      <a className={styles.skipLink} href="#diary-content">{uk ? "Перейти до щоденника" : "Skip to diary"}</a>
      <div className={styles.navRow}><strong>BodyCast</strong><AppNav active="calorieDiary" /></div>
      <div className={styles.topRow}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Харчування · облік за день" : "Nutrition · daily log"}</p>
          <h1>{uk ? "Щоденник калорій" : "Calorie diary"}</h1>
          <p className={styles.intro}>{uk ? "Записуйте продукти й порції. Невідомі дані залишаються невідомими." : "Log foods and portions. Missing nutrition stays unknown."}</p>
        </div>
      </header>

      <div className={styles.topTools}>
      <StreakBadge streak={streak} state={streakState} idleDays={idleDays} uk={uk} />

      <section className={styles.dayBar} aria-label={uk ? "Обрана дата" : "Selected date"}>
        <button type="button" className={styles.stepButton} onClick={() => setDate((current) => addCalendarDays(current, -1))} aria-label={uk ? "Попередній день" : "Previous day"}>‹</button>
        <div className={styles.datePicker} ref={pickerRef}>
          <span className={styles.dateCaption}>{uk ? "День запису" : "Diary date"}</span>
          <button type="button" ref={dateButtonRef} className={styles.dateButton} aria-haspopup="dialog" aria-expanded={calendarOpen} onClick={toggleCalendar}>
            <span>{dateText}</span>
            <Icon path={ICON_CALENDAR} />
          </button>
          {calendarOpen && (
            <DayCalendar
              value={date}
              month={calendarMonth}
              logged={loggedDays}
              loading={calendarLoading}
              uk={uk}
              intlLocale={intlLocale}
              onMonthChange={showCalendarMonth}
              onPick={pickDate}
            />
          )}
        </div>
        <button type="button" className={styles.stepButton} onClick={() => setDate((current) => addCalendarDays(current, 1))} aria-label={uk ? "Наступний день" : "Next day"}>›</button>
        <button type="button" className={styles.todayButton} onClick={() => setDate(todayInCalendarTimeZone())}>{uk ? "Сьогодні" : "Today"}</button>
      </section>
      </div>
      </div>

      <section className={styles.summary} aria-label={uk ? "Підсумок за день" : "Daily totals"} aria-busy={loading}>
        <div className={styles.summaryHeading}><h2>{uk ? "За день" : "Day total"}</h2><span>{new Intl.DateTimeFormat(intlLocale, { dateStyle: "full", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}</span></div>
        <div className={styles.metrics}>
          {statKeys.map((key, index) => {
            const value = totals[key];
            const target = targets?.[targetKeyFor[key]] ?? null;
            const digits = key === "caloriesKcal" ? 0 : 1;
            const hasGoal = target !== null && target > 0;
            const share = hasGoal && value !== null ? Math.min(value / target, 1) : 0;
            return (
              <div className={styles.metric} data-primary={index === 0 || undefined} data-macro={index === 0 ? undefined : macroColorKey[key as MacroKey]} data-over={hasGoal && value !== null && value > target ? true : undefined} key={key}>
                <span className={styles.metricLabel}>{statLabels[index]}</span>
                <strong className={styles.metricValue}>
                  <DisplayValue value={value} digits={digits} locale={intlLocale} unavailableLabel={unavailableLabel} />
                  {hasGoal && <span className={styles.metricOf}> / {format(target, digits)}</span>}
                </strong>
                <small>{statUnits[index]}</small>
                {hasGoal && <span className={styles.meter} aria-hidden="true"><span style={{ width: `${share * 100}%` }} /></span>}
                {hasGoal && <span className={styles.goalNote}>{goalNote(value, target, digits)}</span>}
              </div>
            );
          })}
        </div>
        {fibre.tracking && !loading && !loadError && <FibreSummary total={totals.fibreG ?? null} known={dayFibre.knownG} unknownCount={dayFibre.unknownCount} reference={fibre.reference} locale={intlLocale} uk={uk} />}
        {hasMissing && <p className={styles.partialNote} role="status">{uk ? "Підсумок неповний: принаймні для одного продукту немає всіх показників." : "Partial total: one or more products have missing nutrition values."}</p>}
        {!goalSet && <p className={styles.goalHint}>{uk ? "Задайте денну ціль, щоб бачити, скільки ще залишилось." : "Set a daily goal to see what is left."} <a href="/settings/profile">{uk ? "Відкрити профіль" : "Open profile"}</a></p>}
      </section>

      <section className={styles.actionBar} aria-label={uk ? "Додати в щоденник" : "Add to diary"}>
        <div className={styles.searchField}>
          <button type="button" className={styles.searchTrigger} onClick={() => openSearch(mealSlot)} aria-haspopup="dialog">
            <Icon path={ICON_SEARCH} />
            <span>{uk ? "Знайти продукт…" : "Find a food…"}</span>
          </button>
          <button className={styles.scanButton} type="button" onClick={() => openSearch(mealSlot, true)} aria-label={uk ? "Сканувати штрихкод" : "Scan barcode"} title={uk ? "Сканувати штрихкод" : "Scan barcode"}>
            <BarcodeIcon />
          </button>
        </div>
        <button type="button" className={styles.newProductButton} onClick={() => { setSearch(null); setNewProduct({ name: "", barcode: null }); }}>
          <Icon path={ICON_PLUS} />
          <span>{uk ? "Новий продукт" : "New food"}</span>
        </button>
        <button type="button" className={styles.quickMacroButton} onClick={() => { setQuickError(""); setQuickOpen(true); }}>
          <Icon path={ICON_BOLT} />
          <span>{uk ? "Швидке КБЖУ" : "Quick macros"}</span>
        </button>
      </section>

      <div className={styles.content} id="diary-content">
        <section className={styles.entriesPanel} aria-labelledby="entries-title" aria-busy={loading}>
          <div className={styles.sectionHeading}><div><h2 id="entries-title">{uk ? "Записи дня" : "Day entries"}</h2><p>{uk ? `${entries.length} ${ukPlural(entries.length)}` : `${entries.length} ${entries.length === 1 ? "item" : "items"}`}</p></div></div>
          {loadError && <p className={styles.error} role="alert">{loadError}<button className={styles.textButton} type="button" onClick={() => void loadDiary()}>{uk ? "Повторити" : "Retry"}</button></p>}
          {!loadError && loading && <p className={styles.status} role="status">{uk ? "Завантажуємо записи…" : "Loading entries…"}</p>}
          {!loadError && !loading && MEAL_SLOTS.map((slot) => {
            const items = entries.filter((entry) => entry.mealSlot === slot);
            const subtotal = sumOrNull(items.map((entry) => entry.caloriesKcal));
            return (
              <section className={styles.mealGroup} data-meal={slot} key={slot} aria-labelledby={`meal-${slot}`}>
                <header className={styles.mealHeading}>
                  <div className={styles.mealTitle}>
                    <h3 id={`meal-${slot}`}>{mealLabel(slot)}</h3>
                    <span className={styles.mealSubtotal}>{items.length === 0 ? (uk ? "Немає записів" : "No entries") : <><strong><DisplayValue value={subtotal} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong> {uk ? "ккал" : "kcal"}</>}</span>
                    {items.length > 0 && (
                      <span className={styles.mealMacros} aria-label={uk ? "БЖВ за прийом їжі" : "Macros for this meal"}>
                        <span data-macro="protein">Б <strong><DisplayValue value={sumOrNull(items.map((entry) => entry.proteinG))} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong></span>
                        <span data-macro="fat">Ж <strong><DisplayValue value={sumOrNull(items.map((entry) => entry.fatG))} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong></span>
                        <span data-macro="carbs">В <strong><DisplayValue value={sumOrNull(items.map((entry) => entry.carbsG))} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong></span>
                        <span className={styles.mealMacrosUnit}>{uk ? "г" : "g"}</span>
                        {fibre.tracking && <FibreInline value={sumOrNull(items.map((entry) => entry.fibreG ?? null))} untracked={items.some((entry) => entry.fibreG == null && (entry.fibreUntracked ?? true))} locale={intlLocale} uk={uk} />}
                      </span>
                    )}
                  </div>
                  <button type="button" className={styles.logButton} onClick={() => openSearch(slot)} aria-label={uk ? `Записати в ${mealLabel(slot)}` : `Log to ${mealLabel(slot)}`}>
                    <Icon path={ICON_PLUS} />
                    {uk ? "Записати" : "Log"}
                  </button>
                </header>
                {items.length > 0 && (
                  <div className={styles.entryList}>
                    {items.map((entry) => (
                      <EntryRow
                        key={entry.id}
                        entry={entry}
                        uk={uk}
                        intlLocale={intlLocale}
                        unavailableLabel={unavailableLabel}
                        showFibre={fibre.tracking}
                        open={openSwipeId === entry.id}
                        onOpenChange={(next) => setOpenSwipeId(next ? entry.id : null)}
                        onEdit={() => editEntry(entry)}
                        onDelete={() => void deleteEntry(entry)}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          {!loadError && !loading && hasMissing && <p className={styles.partialNote}>{uk ? "— означає, що показник невідомий; він не входить у повний підсумок." : "— means the value is unknown and isn’t treated as zero."}</p>}
        </section>
      </div>

      {actionError && !editor && !quickOpen && !search && <p className={styles.error} role="alert">{actionError}</p>}

      <button type="button" className={`${styles.fab} ${styles.fabQuick} ${styles.fabScan}`} onClick={() => openSearch(mealSlot, true)} aria-label={uk ? "Сканувати штрихкод" : "Scan barcode"}>
        <BarcodeIcon />
      </button>
      <button type="button" className={`${styles.fab} ${styles.fabQuick}`} onClick={() => { setQuickError(""); setQuickOpen(true); }} aria-label={uk ? "Швидке додавання КБЖУ" : "Quick macros"}>
        <Icon path={ICON_BOLT} />
      </button>
      <button type="button" className={styles.fab} onClick={() => openSearch(mealSlot)} aria-label={uk ? "Додати продукт" : "Add food"}>
        <Icon path={ICON_PLUS} />
      </button>

      {search && (
        <FoodSearchDialog
          memory={searchMemory}
          onRemember={rememberSearch}
          locale={locale}
          uk={uk}
          intlLocale={intlLocale}
          mealLabel={mealLabel(mealSlot)}
          fibreTracking={fibre.tracking}
          flash={addFlash}
          startScanning={search.startScanning}
          onClose={() => setSearch(null)}
          onPick={(product) => startAdd(product, true)}
          onNewProduct={(name, barcode) => { setSearch(null); setNewProduct({ name, barcode }); }}
        />
      )}

      {newProduct && (
        <NewProductDialog
          uk={uk}
          intlLocale={intlLocale}
          initialName={newProduct.name}
          initialBarcode={newProduct.barcode}
          fibreTracking={fibre.tracking}
          onClose={() => setNewProduct(null)}
          onCreated={startAdd}
          onExisting={startAdd}
        />
      )}

      {editor && (
        <DiaryDialog
          titleId="editor-title"
          title={editor.mode === "edit" ? (editor.portionLabel ? (uk ? "Редагувати порцію" : "Edit portion") : (uk ? "Редагувати запис" : "Edit entry")) : (uk ? "Продукт і порція" : "Food and portion")}
          description={editor.mode === "edit" ? (editor.quick ? (uk ? "Змініть назву або значення на 100 г. Нижче видно, що вийде в підсумку." : "Change the name or the values per 100 g. The total below is what the entry will hold.") : uk ? "Змініть кількість. Нижче видно, що вийде в підсумку." : "Change the amount. The total below is what the entry will hold.") : (editor.custom ? (editor.correct ? (uk ? "Виправте назву, марку чи харчову цінність цього штрихкоду. Виправлення побачать усі." : "Correct the name, brand or nutrition for this barcode. Everyone will see the fix.") : (uk ? "Змініть назву, марку чи харчову цінність. Збережеться як ваш новий продукт." : "Change the name, brand or nutrition. It is saved as your own new food.")) : (uk ? "Оберіть кількість. Нижче видно, що вийде в підсумку." : "Pick the amount. The total below is what you will log."))}
          closeLabel={uk ? "Закрити" : "Close"}
          busy={saving}
          onClose={() => setEditor(null)}
        >
          <form className={styles.editorForm} onSubmit={saveEditor}>
            {editor.mode === "add" && editor.fromSearch && (
              <button type="button" className={styles.backLink} onClick={backToSearch}>{uk ? "‹ До результатів пошуку" : "‹ Back to search results"}</button>
            )}
            {editor.quick ? <label>{uk ? "Назва" : "Name"}<input name="name" required maxLength={200} defaultValue={editor.product.name} /></label> : editor.mode === "add" && editor.custom ? <>
            <label>{uk ? "Назва" : "Name"}<input name="name" required maxLength={200} defaultValue={editor.product.name} /></label>
            <label>{uk ? "Марка" : "Brand"}<input name="brand" maxLength={120} defaultValue={editor.product.brand ?? ""} /></label>
            </> : <div className={styles.editingProduct}><strong className={displayFoodName(editor.product).original ? styles.originalName : undefined}>{displayFoodName(editor.product).text}{editor.product.verified && <VerifiedMark uk={uk} />}<AiMarkFor product={editor.product} uk={uk} /></strong>{editor.product.brand && <span>{editor.product.brand}</span>}<ProductFacts product={editor.product} uk={uk} /></div>}
            <label>{uk ? "Прийом їжі" : "Meal"}<select name="mealSlot" defaultValue={editor.mealSlot}>{MEAL_SLOTS.map((slot) => <option key={slot} value={slot}>{mealLabel(slot)}</option>)}</select></label>
            {(editor.mode === "edit" ? !editor.quick : !editor.custom && Boolean(editor.product.portions?.length)) && (
              <label>{uk ? "Порція" : "Portion"}<select name="portion" value={editor.portion === null ? "" : String(editor.portion)} onChange={(event) => setEditor({ ...editor, portion: event.target.value === "" ? null : Number(event.target.value), amount: event.target.value === "" ? (editor.mode === "edit" ? String(Math.round(gramsFor(editor) ?? 100)) : "100") : "1" })}><option value="">{uk ? "Грамів або мілілітрів" : "Grams or milliliters"}</option>{(editor.product.portions ?? []).map((portion) => <option key={portion.sortOrder} value={String(portion.sortOrder)}>{`${localizePortionLabel(portion.label, uk)} · ${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(portion.amount)} ${editorUnit}`}</option>)}</select></label>
            )}
            {editor.quick ? null : (editor.mode === "edit" ? (editor.product.portions ? editor.portion !== null : Boolean(editor.portionLabel)) : (!editor.custom && editor.portion !== null)) ? (
              <label>{uk ? "Кількість порцій" : "Portions"}<input name="count" type="text" inputMode="decimal" autoComplete="off" required value={editor.amount} onFocus={(event) => placeCaretAtEnd(event.currentTarget)} onChange={(event) => setEditor({ ...editor, amount: sanitizeAmountText(event.target.value) })} /></label>
            ) : (
              <label>{uk ? "Кількість" : "Amount"}<div className={styles.amountInput}><input name="amount" type="text" inputMode="decimal" autoComplete="off" required value={editor.amount} onFocus={(event) => placeCaretAtEnd(event.currentTarget)} onChange={(event) => setEditor({ ...editor, amount: sanitizeAmountText(event.target.value) })} />{!(editor.mode === "add" && editor.custom && !editor.correct) ? <span className={styles.unitReadOnly}>{unitName(editor.product.unit, uk)}</span> : <select name="unit" value={editor.product.unit} onChange={(event) => setEditor((previous) => previous && ({ ...previous, product: { ...previous.product, unit: event.target.value as Unit } }))} aria-label={uk ? "Одиниця" : "Unit"}>{UNITS.map((item) => <option key={item} value={item}>{unitName(item, uk)}</option>)}</select>}</div></label>
            )}
            <section className={styles.preview} aria-live="polite" aria-label={uk ? "Підсумок порції" : "Portion total"}>
              <p className={styles.previewCaption}>{editorGrams === null
                ? (uk ? "Введіть кількість, щоб побачити БЖУ." : "Enter an amount to see the macros.")
                : (uk ? `Разом за ${format(editorGrams, 1)} ${editorUnit}` : `Total for ${format(editorGrams, 1)} ${editorUnit}`)}</p>
              <div className={styles.previewValues}>
                <span><strong><DisplayValue value={editorTotals?.caloriesKcal ?? null} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong> {uk ? "ккал" : "kcal"}</span>
                <span data-macro="protein">Б <strong><DisplayValue value={editorTotals?.proteinG ?? null} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong> г</span>
                <span data-macro="fat">Ж <strong><DisplayValue value={editorTotals?.fatG ?? null} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong> г</span>
                <span data-macro="carbs">В <strong><DisplayValue value={editorTotals?.carbsG ?? null} digits={1} locale={intlLocale} unavailableLabel={unavailableLabel} /></strong> г</span>
                {fibre.tracking && <FibreInline value={editorFibre} untracked={editor.product.fibreUntracked} unit locale={intlLocale} uk={uk} />}
              </div>
            </section>
            {editor.mode === "add" && editor.custom && (
              <div className={styles.customizeRow}>
                <small>{editor.correct
                  ? (uk ? "Виправлення збережеться в базі для всіх. Продукт втратить зелену галочку, доки його не перевірять." : "The fix is saved in the database for everyone. The food loses its green tick until it is verified.")
                  : (uk ? "Запишеться як новий продукт, що його додали ви. Оригінал у базі не зміниться." : "This is saved as a new food that you added. The original in the database stays as it is.")}</small>
                <button type="button" className={styles.textButton} onClick={cancelCustom}>{uk ? "Повернутися до продукту з бази" : "Back to the database food"}</button>
              </div>
            )}
            {(editor.quick || (editor.mode === "add" && editor.custom)) && <fieldset className={styles.nutrientFields}><legend>{editor.quick ? (uk ? "Харчова цінність запису" : "Nutrition of this entry") : uk ? `Харчова цінність на 100 ${editorUnit}` : `Nutrition per 100 ${editorUnit}`}</legend>{statKeys.map((key, index) => <label key={key} data-macro={statFieldColor[key]}>{statLabels[index]}<span className={styles.fieldRow}><input name={key} type="number" min="0" max="100000" step="any" placeholder="—" value={editor.per100[key]} onChange={(event) => setEditor((previous) => previous && ({ ...previous, per100: { ...previous.per100, [key]: event.target.value } }))} /><small>{statUnits[index]}</small></span></label>)}{fibre.tracking && <label data-macro="fibre">{uk ? "Клітковина" : "Fibre"}<span className={styles.fieldRow}><input name="fibreG" type="number" min="0" max="100000" step="any" placeholder="—" value={editor.fibre ?? ""} onChange={(event) => setEditor((previous) => previous && ({ ...previous, fibre: event.target.value }))} /><small>{uk ? "г" : "g"}</small></span></label>}</fieldset>}
            {actionError && <p className={styles.error} role="alert">{actionError}</p>}
            <div className={styles.dialogActions}><button type="button" className={styles.secondaryButton} onClick={() => setEditor(null)} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button><button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? (uk ? "Зберігаємо…" : "Saving…") : (editor.mode === "edit" ? (editor.portionLabel ? (uk ? "Зберегти порцію" : "Save portion") : (uk ? "Зберегти запис" : "Save entry")) : (uk ? "Додати" : "Add"))}</button></div>
            {editor.mode === "add" && !editor.custom && (
              <div className={styles.editorMore}>
                <ProductDetails product={editor.product} uk={uk} />
                <div className={styles.customizeRow}>
                  {editor.product.id && editor.product.barcode ? <>
                    <button type="button" className={styles.textButton} onClick={startCustom}>{uk ? "Виправити продукт" : "Correct this food"}</button>
                    <small>{uk ? "Неправильні назва чи КБЖУ? Один штрихкод — один продукт, тому виправлення побачать усі. Попередні значення ми збережемо." : "Wrong name or nutrition? One barcode is one food, so the fix is shared. We keep the previous values."}</small>
                  </> : <>
                    <button type="button" className={styles.textButton} onClick={startCustom}>{uk ? "Змінити для себе" : "Edit for myself"}</button>
                    <small>{uk ? "Створить ваш власний продукт на основі цього. Оригінал у базі не зміниться." : "Creates your own food based on this one. The original in the database stays as it is."}</small>
                  </>}
                </div>
              </div>
            )}
          </form>
        </DiaryDialog>
      )}

      {quickOpen && (
        <DiaryDialog
          titleId="quick-title"
          title={uk ? "Швидке додавання КБЖУ" : "Quick macros"}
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
              {statKeys.map((key, index) => <label key={key} data-macro={statFieldColor[key]}>{statLabels[index]}<span className={styles.fieldRow}><input name={key} type="number" min="0" max="100000" step="0.1" required /><small>{statUnits[index]}</small></span></label>)}
              {fibre.tracking && <label data-macro="fibre">{uk ? "Клітковина" : "Fibre"}<span className={styles.fieldRow}><input name="fibreG" type="number" min="0" max="100000" step="0.1" placeholder="—" /><small>{uk ? "г" : "g"}</small></span></label>}
            </fieldset>
            {quickError && <p className={styles.error} role="alert">{quickError}</p>}
            <div className={styles.dialogActions}><button type="button" className={styles.secondaryButton} onClick={() => setQuickOpen(false)} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button><button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? (uk ? "Зберігаємо…" : "Saving…") : (uk ? "Додати в щоденник" : "Add to diary")}</button></div>
          </form>
        </DiaryDialog>
      )}
    </main>
  );
}
