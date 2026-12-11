import { useEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { BarcodeScanner } from "./scanner";
import { BarcodeIcon, DiaryDialog, Icon, ICON_PLUS, ICON_SEARCH, localizedError, normalizeSearch, type Product, type ProductsResponse, ProductFacts, responseJson, VerifiedMark } from "./diary-shared";
import styles from "./diary.module.css";

export function ProductList({ products, uk, intlLocale, onPick }: { products: Product[]; uk: boolean; intlLocale: string; onPick: (product: Product) => void }) {
  return (
    <ul className={styles.productList}>
      {products.map((product, index) => (
        <li key={product.id ?? `${product.name}-${product.brand ?? ""}-${index}`}>
          <div className={styles.productText}>
            <strong>{product.name}{product.verified && <VerifiedMark uk={uk} />}</strong>
            {product.brand && <span>{product.brand}</span>}
            <ProductFacts product={product} uk={uk} />
            <small>{product.caloriesKcal === null
              ? (uk ? "Калорійність не вказана" : "Calories unavailable")
              : `${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(product.caloriesKcal)} ${uk ? "ккал" : "kcal"} / 100 ${product.unit}`}</small>
          </div>
          <button className={styles.iconButton} type="button" onClick={() => onPick(product)} aria-label={uk ? `Додати ${product.name}` : `Add ${product.name}`} title={uk ? "Додати" : "Add"}>
            <Icon path={ICON_PLUS} />
          </button>
        </li>
      ))}
    </ul>
  );
}

// Full-screen on phones. Recent foods match instantly while typing; the whole catalog is searched on Enter or the search button.
export type SearchMemory = { query: string; results: Product[] | null; resultsTitle: string };

// Reopened after a product was picked: the query and its results come back, so the search is not repeated.
export function FoodSearchDialog({ locale, uk, intlLocale, mealLabel, startScanning, memory, onRemember, onClose, onPick, onNewProduct }: {
  locale: ComponentProps<typeof BarcodeScanner>["locale"]; uk: boolean; intlLocale: string; mealLabel: string; startScanning: boolean;
  memory: SearchMemory | null; onRemember: (state: SearchMemory) => void;
  onClose: () => void; onPick: (product: Product) => void; onNewProduct: (name: string, barcode: string | null) => void;
}) {
  const [query, setQuery] = useState(memory?.query ?? "");
  const [recent, setRecent] = useState<Product[]>([]);
  const [recentState, setRecentState] = useState<"loading" | "ready" | "error">("loading");
  const [results, setResults] = useState<Product[] | null>(memory?.results ?? null);
  const [resultsTitle, setResultsTitle] = useState(memory?.resultsTitle ?? "");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [scannerOpen, setScannerOpen] = useState(startScanning);
  // The barcode of the last scan, so a food that is not in the database can be added with it.
  const [scannedCode, setScannedCode] = useState<string | null>(null);
  const sequence = useRef(0);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadRecent() {
      try {
        const body = await responseJson<ProductsResponse>(await fetch("/api/v1/calorie-diary/recent", { cache: "no-store", signal: controller.signal }));
        if (controller.signal.aborted) return;
        setRecent(Array.isArray(body.products) ? body.products : []);
        setRecentState("ready");
      } catch {
        if (!controller.signal.aborted) setRecentState("error");
      }
    }
    void loadRecent();
    return () => controller.abort();
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    onRemember({ query, results, resultsTitle });
  }, [query, results, resultsTitle, onRemember]);

  function cancelPending() {
    sequence.current += 1;
    request.current?.abort();
    request.current = null;
    setSearching(false);
  }

  async function runSearch(url: string, title: string) {
    cancelPending();
    const current = sequence.current;
    const controller = new AbortController();
    request.current = controller;
    setSearching(true);
    setSearchError("");
    setResults(null);
    setResultsTitle(title);
    try {
      const body = await responseJson<ProductsResponse>(await fetch(url, { cache: "no-store", signal: controller.signal }));
      if (current !== sequence.current) return;
      setResults(Array.isArray(body.products) ? body.products : []);
    } catch (error) {
      if (current === sequence.current) setSearchError(localizedError(error, uk));
    } finally {
      if (current === sequence.current) {
        setSearching(false);
        request.current = null;
      }
    }
  }

  function onQueryChange(next: string) {
    setQuery(next);
    setScannedCode(null);
    cancelPending();
    setResults(null);
    setSearchError("");
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = query.trim();
    if (term.length < 2) {
      setSearchError(uk ? "Введіть щонайменше два символи." : "Enter at least two characters.");
      return;
    }
    void runSearch(`/api/v1/food-catalog?q=${encodeURIComponent(term)}`, uk ? "Результати з усієї бази" : "Results from the whole database");
  }

  function lookupBarcode(code: string) {
    if (!/^\d{8,14}$/.test(code)) {
      setSearchError(uk ? "Не вдалося прочитати штрихкод. Скануйте ще раз." : "Could not read the barcode. Scan it again.");
      return;
    }
    setQuery("");
    setScannedCode(code);
    void runSearch(`/api/v1/food-catalog?barcode=${encodeURIComponent(code)}`, uk ? `Штрихкод ${code}` : `Barcode ${code}`);
  }

  const needle = normalizeSearch(query.trim());
  const recentMatches = needle ? recent.filter((product) => normalizeSearch(`${product.name} ${product.brand ?? ""}`).includes(needle)) : recent;
  const showingRecent = results === null && !searching;
  const newProductButton = (label: string) => (
    <button className={styles.textButton} type="button" onClick={() => onNewProduct(scannedCode ? "" : query.trim(), scannedCode)}>{label}</button>
  );

  return (
    <>
      <DiaryDialog
        titleId="search-title"
        title={uk ? "Пошук продукту" : "Find a food"}
        description={uk ? `Запис піде в «${mealLabel}». Прийом можна змінити після вибору.` : `Logging to ${mealLabel}. You can change the meal after you pick a food.`}
        closeLabel={uk ? "Закрити" : "Close"}
        busy={false}
        onClose={onClose}
        className={styles.searchDialog}
      >
        <form className={styles.searchForm} role="search" onSubmit={onSubmit}>
          <label className={styles.fieldLabel} htmlFor="food-search">{uk ? "Назва продукту" : "Food name"}</label>
          <div className={styles.searchField}>
            <input
              id="food-search"
              data-autofocus
              type="search"
              enterKeyHint="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={uk ? "Наприклад, яблуко або вівсяне молоко" : "For example, apple or oat milk"}
              autoComplete="off"
            />
            <button className={styles.scanButton} type="button" onClick={() => setScannerOpen(true)} aria-label={uk ? "Сканувати штрихкод" : "Scan barcode"} title={uk ? "Сканувати штрихкод" : "Scan barcode"}>
              <BarcodeIcon />
            </button>
          </div>
          <div className={styles.searchSubmitRow}>
            <p className={styles.hint}>{uk ? "Недавні з’являються одразу. Enter шукає в усій базі." : "Recent foods show as you type. Enter searches the whole database."}</p>
            <button type="submit" className={styles.secondaryButton} disabled={searching}>
              <Icon path={ICON_SEARCH} />
              {uk ? "Шукати в базі" : "Search database"}
            </button>
          </div>
        </form>

        {searchError && <p className={styles.error} role="alert">{searchError}</p>}
        {searching && <p className={styles.status} role="status">{uk ? "Шукаємо в усій базі…" : "Searching the whole database…"}</p>}

        {showingRecent && (
          <section className={styles.resultSection} aria-labelledby="recent-title">
            <h3 id="recent-title">{uk ? "Недавні" : "Recent"}</h3>
            {recentState === "loading" && <p className={styles.status} role="status">{uk ? "Завантажуємо недавні…" : "Loading recent foods…"}</p>}
            {recentState === "error" && <p className={styles.error} role="alert">{uk ? "Недавні продукти не завантажились. Пошук у всій базі працює." : "Recent foods did not load. Searching the whole database still works."}</p>}
            {recentState === "ready" && recentMatches.length > 0 && <ProductList products={recentMatches} uk={uk} intlLocale={intlLocale} onPick={onPick} />}
            {recentState === "ready" && recentMatches.length > 0 && <div className={styles.noResults}>{newProductButton(uk ? "Додати новий продукт" : "Add a new food")}</div>}
            {recentState === "ready" && recentMatches.length === 0 && (
              <p className={styles.noResults}>{query.trim()
                ? (uk ? "Серед недавніх такого немає. Натисніть Enter, щоб знайти в усій базі." : "Not among your recent foods. Press Enter to search the whole database.")
                : (uk ? "Ще немає недавніх продуктів. Почніть пошук." : "No recent foods yet. Start a search.")}</p>
            )}
          </section>
        )}

        {results !== null && !searching && (
          <section className={styles.resultSection} aria-labelledby="results-title">
            <h3 id="results-title">{resultsTitle}</h3>
            {results.length > 0 ? (
              <>
                <ProductList products={results} uk={uk} intlLocale={intlLocale} onPick={onPick} />
                {results.some((product) => product.verified) && results.some((product) => product.verified === false) && (
                  <p className={styles.hint}>{uk ? "Зелена галочка — продукт із перевіреної бази. Без галочки — додано користувачами." : "Green tick: from the verified database. No tick: added by users."}</p>
                )}
                <div className={styles.noResults}>
                  <p>{uk ? "Немає потрібного?" : "Not what you need?"}</p>
                  {newProductButton(uk ? "Додати новий продукт" : "Add a new food")}
                </div>
              </>
            ) : (
              <div className={styles.noResults}>
                <p>{scannedCode ? (uk ? `Штрихкод ${scannedCode} у базі не знайдено.` : `Barcode ${scannedCode} is not in the database.`) : (uk ? "Не знайшли потрібного продукту?" : "Couldn’t find the food?")}</p>
                {newProductButton(uk ? "Додати новий продукт" : "Add a new food")}
              </div>
            )}
          </section>
        )}
      </DiaryDialog>
      {scannerOpen && <BarcodeScanner locale={locale} onClose={() => setScannerOpen(false)} onCode={(code) => { setScannerOpen(false); lookupBarcode(code); }} />}
    </>
  );
}
