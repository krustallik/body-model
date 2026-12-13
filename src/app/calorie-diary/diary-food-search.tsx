import { useEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { BarcodeScanner } from "./scanner";
import { BarcodeIcon, DiaryDialog, Icon, ICON_PLUS, ICON_SEARCH, localizedError, normalizeSearch, readRecentFoodsCache, type Product, type ProductsResponse, ProductFacts, responseJson, VerifiedMark, writeRecentFoodsCache } from "./diary-shared";
import styles from "./diary.module.css";
import { unitBasis, unitLabel } from "./diary-shared";

// Protein, fat and carbs per 100 g or ml, in the same compact form on every width.
function macroLine(product: Product, uk: boolean, intlLocale: string): string {
  const format = (value: number | null) => (value === null ? "—" : new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(value));
  const letters = uk ? ["Б", "Ж", "В"] : ["P", "F", "C"];
  return `${letters[0]} ${format(product.proteinG)} · ${letters[1]} ${format(product.fatG)} · ${letters[2]} ${format(product.carbsG)} ${uk ? "г" : "g"}`;
}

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
              : `${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(product.caloriesKcal)} ${uk ? "ккал" : "kcal"} / ${unitBasis(product.unit)} ${unitLabel(product.unit, uk)}`} · {macroLine(product, uk, intlLocale)}</small>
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
export type SearchMemory = { query: string; results: Product[] | null; resultsTitle: string; searchUrl: string | null; hasMore: boolean };

const PAGE_SIZE = 20;

// Reopened after a product was picked: the query and its results come back, so the search is not repeated.
export function FoodSearchDialog({ locale, uk, intlLocale, mealLabel, startScanning, memory, onRemember, onClose, onPick, onNewProduct }: {
  locale: ComponentProps<typeof BarcodeScanner>["locale"]; uk: boolean; intlLocale: string; mealLabel: string; startScanning: boolean;
  memory: SearchMemory | null; onRemember: (state: SearchMemory) => void;
  onClose: () => void; onPick: (product: Product) => void; onNewProduct: (name: string, barcode: string | null) => void;
}) {
  const [query, setQuery] = useState(memory?.query ?? "");
  // The device copy is read up front, so the list shows without waiting for the server.
  const [recent, setRecent] = useState<Product[]>(() => readRecentFoodsCache() ?? []);
  const [recentState, setRecentState] = useState<"loading" | "ready" | "error">(() => (readRecentFoodsCache() ? "ready" : "loading"));
  // Recent foods: on a phone they grow as the list is scrolled; on a wide screen they are split into numbered pages.
  const [recentPage, setRecentPage] = useState(1);
  const [wideScreen, setWideScreen] = useState(false);
  const recentSentinel = useRef<HTMLDivElement | null>(null);
  const [results, setResults] = useState<Product[] | null>(memory?.results ?? null);
  const [resultsTitle, setResultsTitle] = useState(memory?.resultsTitle ?? "");
  const [searchUrl, setSearchUrl] = useState<string | null>(memory?.searchUrl ?? null);
  const [hasMore, setHasMore] = useState(memory?.hasMore ?? false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingRef = useRef(false);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [scannerOpen, setScannerOpen] = useState(startScanning);
  // The barcode of the last scan, so a food that is not in the database can be added with it.
  const [scannedCode, setScannedCode] = useState<string | null>(null);
  const sequence = useRef(0);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const apply = () => setWideScreen(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // Show the device copy at once; the server copy then replaces it, so a slow query does not block the list.
    const cached = readRecentFoodsCache();
    async function loadRecent() {
      try {
        const body = await responseJson<ProductsResponse>(await fetch("/api/v1/calorie-diary/recent?limit=100", { cache: "no-store", signal: controller.signal }));
        if (controller.signal.aborted) return;
        const products = Array.isArray(body.products) ? body.products : [];
        setRecent(products);
        setRecentState("ready");
        writeRecentFoodsCache(products);
      } catch {
        if (!controller.signal.aborted && !cached) setRecentState("error");
      }
    }
    void loadRecent();
    return () => controller.abort();
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    onRemember({ query, results, resultsTitle, searchUrl, hasMore });
  }, [query, results, resultsTitle, searchUrl, hasMore, onRemember]);

  function cancelPending() {
    sequence.current += 1;
    request.current?.abort();
    request.current = null;
    loadingRef.current = false;
    setLoadingMore(false);
    setSearching(false);
  }

  /** Runs a search and returns its products, or null when it was replaced or failed. */
  async function runSearch(url: string, title: string): Promise<Product[] | null> {
    cancelPending();
    const current = sequence.current;
    const controller = new AbortController();
    request.current = controller;
    setSearching(true);
    setSearchError("");
    setResults(null);
    setResultsTitle(title);
    setSearchUrl(url);
    setHasMore(false);
    try {
      const body = await responseJson<ProductsResponse>(await fetch(url, { cache: "no-store", signal: controller.signal }));
      if (current !== sequence.current) return null;
      const products = Array.isArray(body.products) ? body.products : [];
      setResults(products);
      setHasMore(Boolean(body.hasMore));
      return products;
    } catch (error) {
      if (current === sequence.current) setSearchError(localizedError(error, uk));
      return null;
    } finally {
      if (current === sequence.current) {
        setSearching(false);
        request.current = null;
      }
    }
  }

  /** The next page of the current search: results are appended and the offset is how many are already shown. */
  async function loadMore() {
    if (!searchUrl || !hasMore || loadingRef.current || results === null) return;
    const current = sequence.current;
    loadingRef.current = true;
    setLoadingMore(true);
    try {
      const body = await responseJson<ProductsResponse>(await fetch(`${searchUrl}&offset=${results.length}`, { cache: "no-store" }));
      if (current !== sequence.current) return;
      const next = Array.isArray(body.products) ? body.products : [];
      setResults((previous) => (previous ? [...previous, ...next.filter((product) => !previous.some((shown) => shown.id === product.id))] : next));
      setHasMore(Boolean(body.hasMore) && next.length > 0);
    } catch (error) {
      if (current === sequence.current) setSearchError(localizedError(error, uk));
    } finally {
      if (current === sequence.current) {
        loadingRef.current = false;
        setLoadingMore(false);
      }
    }
  }

  // Scrolling near the end of the list loads the next page; the button below does the same for keyboard and screen-reader use.
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore();
    }, { rootMargin: "240px" });
    observer.observe(node);
    return () => observer.disconnect();
    // loadMore reads the latest results and search URL, so the observer is re-created whenever they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMore, results, searchUrl]);

  function onQueryChange(next: string) {
    setQuery(next);
    setRecentPage(1);
    setScannedCode(null);
    cancelPending();
    setResults(null);
    setSearchUrl(null);
    setHasMore(false);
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

  async function lookupBarcode(code: string) {
    if (!/^\d{8,14}$/.test(code)) {
      setSearchError(uk ? "Не вдалося прочитати штрихкод. Скануйте ще раз." : "Could not read the barcode. Scan it again.");
      return;
    }
    setQuery("");
    setScannedCode(code);
    const products = await runSearch(`/api/v1/food-catalog?barcode=${encodeURIComponent(code)}`, uk ? `Штрихкод ${code}` : `Barcode ${code}`);
    // One barcode is one product: a single match goes straight to choosing the amount and meal.
    if (products?.length === 1) onPick(products[0]);
  }

  const needle = normalizeSearch(query.trim());
  const recentMatches = needle ? recent.filter((product) => normalizeSearch(`${product.name} ${product.brand ?? ""}`).includes(needle)) : recent;
  const recentPages = Math.max(1, Math.ceil(recentMatches.length / PAGE_SIZE));
  const currentRecentPage = Math.min(recentPage, recentPages);
  // Phone: everything up to the current page (grows on scroll). Wide screen: only the current numbered page.
  const recentShown = wideScreen
    ? recentMatches.slice((currentRecentPage - 1) * PAGE_SIZE, currentRecentPage * PAGE_SIZE)
    : recentMatches.slice(0, currentRecentPage * PAGE_SIZE);
  const recentHasMore = !wideScreen && currentRecentPage < recentPages;
  const showingRecent = results === null && !searching;

  useEffect(() => {
    const node = recentSentinel.current;
    if (!node || !recentHasMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setRecentPage((page) => page + 1);
    }, { rootMargin: "160px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [recentHasMore, recentShown.length]);

  // Numbered pages for a wide screen: the five around the current page.
  const pageStart = Math.max(1, Math.min(currentRecentPage - 2, recentPages - 4));
  const pageNumbers = Array.from({ length: Math.min(5, recentPages) }, (_, index) => pageStart + index);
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

        <div className={styles.searchScroll}>
        {searchError && <p className={styles.error} role="alert">{searchError}</p>}
        {searching && <p className={styles.status} role="status">{uk ? "Шукаємо в усій базі…" : "Searching the whole database…"}</p>}

        {showingRecent && (
          <section className={styles.resultSection} aria-labelledby="recent-title">
            <h3 id="recent-title">{uk ? "Недавні" : "Recent"}</h3>
            {recentState === "loading" && <p className={styles.status} role="status">{uk ? "Завантажуємо недавні…" : "Loading recent foods…"}</p>}
            {recentState === "error" && <p className={styles.error} role="alert">{uk ? "Недавні продукти не завантажились. Пошук у всій базі працює." : "Recent foods did not load. Searching the whole database still works."}</p>}
            {recentState === "ready" && recentMatches.length > 0 && <ProductList products={recentShown} uk={uk} intlLocale={intlLocale} onPick={onPick} />}
            {recentState === "ready" && recentHasMore && <div ref={recentSentinel} aria-hidden="true" />}
            {recentState === "ready" && wideScreen && recentPages > 1 && (
              <nav className={styles.recentPager} aria-label={uk ? "Сторінки недавніх" : "Recent foods pages"}>
                <button type="button" onClick={() => setRecentPage(currentRecentPage - 1)} disabled={currentRecentPage === 1}>{uk ? "Назад" : "Previous"}</button>
                {pageNumbers.map((number) => (
                  <button key={number} type="button" onClick={() => setRecentPage(number)} aria-current={number === currentRecentPage ? "page" : undefined}>{number}</button>
                ))}
                <button type="button" onClick={() => setRecentPage(currentRecentPage + 1)} disabled={currentRecentPage === recentPages}>{uk ? "Далі" : "Next"}</button>
              </nav>
            )}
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
                {hasMore && (
                  <>
                    <div ref={sentinel} aria-hidden="true" />
                    <button type="button" className={styles.secondaryButton} onClick={() => void loadMore()} disabled={loadingMore}>
                      {loadingMore ? (uk ? "Завантаження…" : "Loading…") : (uk ? "Показати ще" : "Show more")}
                    </button>
                  </>
                )}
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
        </div>
      </DiaryDialog>
      {scannerOpen && <BarcodeScanner locale={locale} onClose={() => setScannerOpen(false)} onCode={(code) => { setScannerOpen(false); void lookupBarcode(code); }} />}
    </>
  );
}
