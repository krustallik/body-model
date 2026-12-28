import { useEffect, useRef, type ReactNode } from "react";
import { type MealSlot } from "@/modules/calorie-diary/meal-slots";
import styles from "./diary.module.css";
import { metricPackageQuantity } from "./package-quantity";

export type Nutrients = { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };

export type NutrientText = Record<keyof Nutrients, string>;

export type Targets = { calorieKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };

import { type Unit, unitLabel } from "@/modules/calorie-diary/units";
import { portionUnitName } from "@/modules/food-catalog/portion-units";
import { macroEnergyAboveCalories } from "@/modules/calorie-diary/macro-energy";
export type { Unit };
export { isUnit, scaleNutrients, UNITS, unitBasis, unitLabel, unitName } from "@/modules/calorie-diary/units";

export type Portion = { sortOrder: number; label: string; amount: number };

export type Product = Nutrients & { id?: string; name: string; nameUa?: string | null; brand: string | null; barcode: string | null; unit: Unit; portions?: Portion[]; verified?: boolean; aiAdded?: boolean;
  // Fibre per 100 (null is unknown, 0 a stated zero); fibreUntracked: made by someone who was not tracking fibre.
  fibreG?: number | null; fibreUntracked?: boolean;
  // Facts that tell similar products apart (from the source datasets); every one is optional.
  category?: string | null; foodGroup?: string | null; description?: string | null; packageQuantity?: string | null;
  labels?: string[]; ingredients?: string | null; nutriscore?: string | null; novaGroup?: number | null;
  // Set only on a recent food: how it was logged last. The add editor starts from it.
  lastEntry?: LastEntry };

export type LastEntry = { amount: number; unit: Unit; portionLabel: string | null; portionCount: number | null };

// The amount the add editor starts with for a recent food: its last entry's portion and count, or its grams.
// Null when there is no usable previous entry, so the editor keeps the default (100 units, or the product's default portion).
export function prefillFromLastEntry(product: Product): { portion: number | null; amount: string } | null {
  const last = product.lastEntry;
  if (!last || last.unit !== product.unit) return null;
  if (last.portionLabel !== null && last.portionCount !== null) {
    const portion = product.portions?.find((item) => item.label === last.portionLabel);
    if (portion) return { portion: portion.sortOrder, amount: String(last.portionCount) };
  }
  // A portion that the product no longer has falls back to the grams the entry held.
  return { portion: null, amount: String(last.amount) };
}

// "Востаннє: 2 × великий (100 г)": how a recent food was logged last, in the app language. A portion shows its count and name.
export function lastEntryText(last: LastEntry, uk: boolean, intlLocale: string): string {
  const format = (value: number) => new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(value);
  const grams = `${format(last.amount)} ${unitLabel(last.unit, uk)}`;
  const prefix = uk ? "Востаннє" : "Last time";
  if (last.portionLabel !== null && last.portionCount !== null) {
    return `${prefix}: ${format(last.portionCount)} × ${portionUnitName(last.portionLabel, uk)} (${grams})`;
  }
  return `${prefix}: ${grams}`;
}

// An amount as the user types it: digits with a decimal separator (dot or comma). Anything else is dropped.
export function sanitizeAmountText(raw: string): string {
  return raw.replace(/[^0-9.,]/g, "");
}

// Puts the caret at the right end of an amount field on focus. Browsers place their own caret after focus, so this
// runs again on the next frame and on the next task. Amount fields are text inputs: number inputs cannot hold a selection.
export function placeCaretAtEnd(input: HTMLInputElement): void {
  const place = () => {
    if (document.activeElement !== input) return;
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch {
      // A field without a selection API keeps the browser's caret.
    }
  };
  place();
  window.requestAnimationFrame(place);
  window.setTimeout(place, 0);
}

export type Entry = Nutrients & { id: string | number; date: string; name: string; brand: string | null; barcode: string | null; amount: number; unit: Unit; mealSlot: MealSlot; quick: boolean; portionLabel: string | null; portionCount: number | null; per100: Nutrients & { fibreG?: number | null }; aiAssisted?: boolean;
  // Absent in an old stored response: read as unknown, not accounted.
  fibreG?: number | null; fibreUntracked?: boolean };

// The day's totals; fibreG is absent in an old response and unknown (null) when any entry's fibre is unknown.
export type DayTotals = Nutrients & { fibreG?: number | null };

export type DiaryResponse = { entries: Entry[]; totals: DayTotals };

export type ProductsResponse = { products: Product[]; hasMore?: boolean };

// Recent foods are kept on this device so the search opens with them at once; the server copy refreshes it.
// Cleared on sign-out, because the browser has no other way to know whose foods these are.
const RECENT_FOODS_KEY = "bodycast.recentFoods.v1";

// The last amount is a snapshot of the diary taken when the list was fetched. The device cache must not keep it, or a cached
// snapshot could prefill an amount the diary has since changed. Prefill waits for the server's list.

export function readRecentFoodsCache(): Product[] | null {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(RECENT_FOODS_KEY) ?? "null");
    // The last amount is part of the cached product: without it the add editor starts from 100 until the server answers.
    return Array.isArray(parsed) ? (parsed as Product[]) : null;
  } catch {
    return null;
  }
}

export function writeRecentFoodsCache(products: Product[]): void {
  try {
    window.localStorage.setItem(RECENT_FOODS_KEY, JSON.stringify(products));
  } catch {
    // Storage full or blocked: the list still loads from the server.
  }
}

export function clearRecentFoodsCache(): void {
  try {
    window.localStorage.removeItem(RECENT_FOODS_KEY);
  } catch {
    // Nothing to clear.
  }
}

export type StreakState = "none" | "lit" | "crying" | "burnt";
export type ActivityResponse = { streak: number; streakState: StreakState; daysSinceLastEntry: number | null; days: string[] };

export type Editor = {
  mode: "add" | "edit";
  product: Product;
  entryId?: string | number;
  mealSlot: MealSlot;
  // The chosen catalog portion (its sortOrder), or null to log by grams or millilitres.
  portion: number | null;
  portionLabel?: string | null;
  // Grams (or millilitres) in one portion of an existing portion entry.
  portionGrams?: number;
  // What the amount field holds: grams or millilitres, or the portion count for a portion.
  amount: string;
  // Nutrition per 100 units as typed. Edit mode starts from the saved entry and changes only when another source is picked.
  per100: NutrientText;
  // Fibre per 100 as typed ("" is unknown); only used while the profile tracks fibre.
  fibre?: string;
  // Edit mode of a quick entry: only its name and nutrition change; the amount is one whole intake.
  quick?: boolean;
  // Add mode: the picked product is being copied into a new product of the user's own; `original` is what it came from.
  custom?: boolean;
  // With custom: the product has a barcode, so it is corrected in place for everyone instead of copied (one barcode, one product).
  correct?: boolean;
  // Opened from a search result: the editor's back button returns to that search.
  fromSearch?: boolean;
  original?: Product;
};

export const emptyNutrients: Nutrients = { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null };

export const emptyNutrientText: NutrientText = { caloriesKcal: "", proteinG: "", fatG: "", carbsG: "" };

export const statKeys: Array<keyof Nutrients> = ["caloriesKcal", "proteinG", "fatG", "carbsG"];

export const round = (value: number) => Math.round(value * 10) / 10;

// Macro colors match the History chart series, so the same nutrient reads the same everywhere.
// The colour key of each nutrition field in a form: the same colours as the day total, with fibre in its own.
export const statFieldColor: Record<keyof Nutrients, string> = { caloriesKcal: "calories", proteinG: "protein", fatG: "fat", carbsG: "carbs" };
export type MacroKey = "proteinG" | "fatG" | "carbsG";

export const macroColorKey: Record<MacroKey, string> = { proteinG: "protein", fatG: "fat", carbsG: "carbs" };

export const targetKeyFor: Record<keyof Nutrients, keyof Targets> = { caloriesKcal: "calorieKcal", proteinG: "proteinG", fatG: "fatG", carbsG: "carbsG" };

export async function responseJson<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null) as (T & { error?: string; message?: string }) | null;
  // The code is kept beside the English message, so that localizedError can say it in the language of the page.
  if (!response.ok) throw Object.assign(new Error(body?.message ?? body?.error ?? `Request failed (${response.status})`), { code: body?.error });
  if (body === null) throw new Error("The server returned an empty response.");
  return body;
}

export function DisplayValue({ value, digits = 0, locale, unavailableLabel }: { value: number | null; digits?: number; locale: string; unavailableLabel: string }) {
  if (value === null || !Number.isFinite(value)) return <span aria-label={unavailableLabel}>—</span>;
  return <>{new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)}</>;
}

// A subtotal is unknown when any entry in the group is unknown; it is never shown as zero.
export function sumOrNull(values: Array<number | null>): number | null {
  return values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

export function ukPlural(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "продуктів";
  if (last === 1) return "продукт";
  if (last >= 2 && last <= 4) return "продукти";
  return "продуктів";
}

export function ukDayCount(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "днів";
  if (last === 1) return "день";
  if (last >= 2 && last <= 4) return "дні";
  return "днів";
}

export function parseNutrient(raw: FormDataEntryValue | null): number | null {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (text === "") return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 100_000 ? round(value) : null;
}

// A typed number: null when empty or not a number. Used for amounts and per-100 values as the user typed them.
export function numberOf(text: string): number | null {
  const raw = text.trim().replace(",", ".");
  if (raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

// A per-100 value from the form: empty is unknown (null); anything else must be a valid non-negative number.
export function readNutrient(text: string): { ok: boolean; value: number | null } {
  const raw = text.trim();
  if (raw === "") return { ok: true, value: null };
  const value = Number(raw.replace(",", "."));
  return Number.isFinite(value) && value >= 0 && value <= 100_000 ? { ok: true, value } : { ok: false, value: null };
}

export function nutrientTextOf(source: Nutrients): NutrientText {
  const text = (value: number | null) => value === null ? "" : String(value);
  return { caloriesKcal: text(source.caloriesKcal), proteinG: text(source.proteinG), fatG: text(source.fatG), carbsG: text(source.carbsG) };
}

export function nutrientsOf(text: NutrientText): Nutrients {
  const value = (raw: string) => {
    const parsed = numberOf(raw);
    return parsed === null || parsed < 0 ? null : parsed;
  };
  return { caloriesKcal: value(text.caloriesKcal), proteinG: value(text.proteinG), fatG: value(text.fatG), carbsG: value(text.carbsG) };
}


// Grams (or millilitres) the editor would log right now, from the amount field and the chosen portion.
export function gramsFor(editor: Editor): number | null {
  const typed = numberOf(editor.amount);
  if (typed === null || typed <= 0) return null;
  if (editor.mode === "edit") {
    // A food with its portions: the chosen measure decides (none chosen means grams or millilitres).
    if (editor.product.portions) {
      const chosen = editor.portion === null ? undefined : editor.product.portions.find((item) => item.sortOrder === editor.portion);
      return chosen ? chosen.amount * typed : typed;
    }
    // A stored portion the food no longer has: its own grams per portion.
    if (editor.portionLabel) return editor.portionGrams ? editor.portionGrams * typed : null;
  }
  if (editor.mode === "add" && editor.portion !== null) {
    const portion = editor.product.portions?.find((item) => item.sortOrder === editor.portion);
    return portion ? portion.amount * typed : null;
  }
  return typed;
}

// Case- and accent-insensitive text for matching recent foods while typing.
export function normalizeSearch(text: string): string {
  return text.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function localizedError(error: unknown, uk: boolean): string {
  const message = error instanceof Error ? error.message : "";
  const code = (error as { code?: unknown } | null)?.code ?? message;
  if (/fetch|network/i.test(message)) return uk ? "Не вдалося з’єднатися із сервером. Перевірте мережу й повторіть." : "Could not reach the server. Check your connection and try again.";
  if (code === "key_name_taken") return uk ? "Ключ з такою назвою вже є. Змініть назву." : "A key with this name already exists. Change the name.";
  if (code === "invalid_password") return uk ? "Пароль не підходить. Перевірте й повторіть." : "Wrong password. Check it and try again.";
  if (code === "rate_limited") return uk ? "Забагато спроб. Повторіть за 15 хвилин." : "Too many tries. Try again in 15 minutes.";
  if (code === "unauthorized") return uk ? "Увійдіть в обліковий запис, щоб переглянути щоденник." : "Sign in to view your diary.";
  if (code === "catalog_portion_unavailable") return uk ? "Цієї порції вже немає в продукті. Оберіть іншу міру або залиште грами." : "That portion is no longer in the food. Choose another measure or keep grams.";
  if (code === "conflicting_patch") return uk ? "Не вдалося змінити міру й кількість разом. Спробуйте ще раз." : "The measure and the amount could not change together. Try again.";
  if (code === "catalog_product_unavailable") return uk ? "Продукт з каталогу більше недоступний. Знайдіть його ще раз." : "That catalog product is no longer available. Search for it again.";
  if (code === "quick_entry_amount_locked") return uk ? "Швидкий запис змінити не можна. Видаліть його й додайте знову." : "A quick entry cannot be resized. Remove it and add it again.";
  if (code === "entry_variant_locked") return uk ? "Цей запис не можна перемкнути на інше джерело." : "This entry cannot switch to another source.";
  if (code === "catalog_unit_mismatch") return uk ? "Цей продукт вимірюється в іншій одиниці." : "That product is measured in another unit.";
  return message || (uk ? "Не вдалося виконати запит." : "The request could not be completed.");
}

export function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export const ICON_PLUS = "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z";
export const ICON_CHECK = "M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z";

export const ICON_SEARCH = "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z";

export const ICON_PENCIL = "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z";

export const ICON_TRASH = "M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z";

export const ICON_BOLT = "M7 2v11h3v9l7-12h-4l4-8z";

export const ICON_CALENDAR = "M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zM5 8V6h14v2H5z";

export function BarcodeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path d="M3 4h2v16H3zM6.5 4h1v16h-1zM9.5 4h2v16h-2zM13.5 4h1v16h-1zM16.5 4h1v16h-1zM19 4h2v16h-2z" fill="currentColor" />
    </svg>
  );
}

// Shared dialog shell: closes on Escape and backdrop click, keeps Tab inside the dialog.
// The element marked data-autofocus gets focus on open; otherwise the first control does.
export function DiaryDialog({ titleId, title, description, closeLabel, busy, onClose, children, className }: {
  titleId: string; title: string; description: string; closeLabel: string; busy: boolean; onClose: () => void; children: ReactNode; className?: string;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = dialogRef.current;
    (root?.querySelector<HTMLElement>("[data-autofocus]") ?? root?.querySelector<HTMLElement>("button, input, select"))?.focus();
  }, []);
  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section ref={dialogRef} className={`${styles.dialog} ${className ?? ""}`.trim()} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => {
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

// Green tick for products from the reference database. Products users added themselves carry no tick.
const NOVA_LABELS: Record<number, [string, string]> = { 1: ["необроблений", "unprocessed"], 2: ["кулінарний інгредієнт", "culinary ingredient"], 3: ["перероблений", "processed"], 4: ["ультраперероблений", "ultra-processed"] };

/** A compact line that helps tell similar products apart: package size, category, description. */
export function ProductFacts({ product, uk }: { product: Product; uk: boolean }) {
  const parts = [product.packageQuantity ? metricPackageQuantity(product.packageQuantity, uk) : null, product.category, product.description].filter((part): part is string => Boolean(part));
  const unique = parts.filter((part, index) => parts.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === index);
  const badges: Array<{ key: string; text: string; title: string }> = [];
  if (product.novaGroup) badges.push({ key: "nova", text: `NOVA ${product.novaGroup}`, title: NOVA_LABELS[product.novaGroup]?.[uk ? 0 : 1] ?? "" });
  if (product.nutriscore) badges.push({ key: "nutri", text: `Nutri-Score ${product.nutriscore.toUpperCase()}`, title: "Nutri-Score" });
  if (unique.length === 0 && badges.length === 0) return null;
  return (
    <span className={styles.productFacts}>
      {unique.length > 0 && <span className={styles.factsLine}>{unique.join(" · ")}</span>}
      {badges.map((badge) => <span key={badge.key} className={styles.factBadge} title={badge.title}>{badge.text}</span>)}
    </span>
  );
}

/** What the product is: category, package, labels and ingredients, folded so the editor stays short. */
export function ProductDetails({ product, uk }: { product: Product; uk: boolean }) {
  const rows: Array<[string, string]> = [];
  if (product.description) rows.push([uk ? "Опис" : "Description", product.description]);
  if (product.category) rows.push([uk ? "Категорія" : "Category", product.category]);
  if (product.foodGroup && product.foodGroup !== product.category) rows.push([uk ? "Група" : "Group", product.foodGroup]);
  if (product.packageQuantity) rows.push([uk ? "Упаковка" : "Package", metricPackageQuantity(product.packageQuantity, uk)]);
  if (product.labels && product.labels.length > 0) rows.push([uk ? "Позначки" : "Labels", product.labels.join(", ")]);
  if (product.novaGroup) rows.push([uk ? "Обробка (NOVA)" : "Processing (NOVA)", `${product.novaGroup} · ${NOVA_LABELS[product.novaGroup]?.[uk ? 0 : 1] ?? ""}`]);
  if (product.nutriscore) rows.push(["Nutri-Score", product.nutriscore.toUpperCase()]);
  if (product.ingredients) rows.push([uk ? "Склад" : "Ingredients", product.ingredients]);
  if (rows.length === 0) return null;
  return (
    <details className={styles.productDetails}>
      <summary>{uk ? "Склад і деталі продукту" : "Ingredients and details"}</summary>
      <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </details>
  );
}

/** Marks a product an AI agent added to the shared catalog. Its text is the badge; nothing is shown for a product without the flag. */
export function AiMark({ uk }: { uk: boolean }) {
  const label = uk ? "Додано ШІ-агентом" : "Added by an AI agent";
  return <span className={styles.aiMark} title={label}>{uk ? "ШІ" : "AI"}</span>;
}

/** The AI badge for a catalog product, or nothing when the product was not added by an agent (or the flag is missing). */
export function AiMarkFor({ product, uk }: { product: { aiAdded?: boolean }; uk: boolean }) {
  return product.aiAdded === true ? <AiMark uk={uk} /> : null;
}

export function VerifiedMark({ uk }: { uk: boolean }) {
  const label = uk ? "З перевіреної бази" : "From the verified database";
  return (
    <span className={styles.verifiedMark} role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </span>
  );
}

/** Asks about calories that are far below what the macros carry (a missing digit); true when the numbers fit or the person keeps them. */
export function confirmMacroEnergy(value: Nutrients, uk: boolean): boolean {
  const energy = macroEnergyAboveCalories(value);
  return energy === null || window.confirm(uk
    ? `Білки, жири й вуглеводи дають приблизно ${energy} ккал, а введено ${value.caloriesKcal} ккал. Зберегти так?`
    : `Protein, fat and carbs carry about ${energy} kcal, but you typed ${value.caloriesKcal} kcal. Save it anyway?`);
}
