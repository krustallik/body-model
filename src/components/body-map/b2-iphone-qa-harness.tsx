"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import {
  buildBodyMapQaReport,
  classifyGlbCacheEvidence,
  sanitizeResourcePath,
  summarizeBodyMapUrl,
  summarizeFrameIntervals,
  type BodyMapQaRun,
} from "@/modules/body-map/b2-iphone-qa-report";
import styles from "./b2-iphone-qa-harness.module.css";

const STORAGE_KEY = "bodycast-b2-iphone-qa-run-v2";
const CAPTURE_MS = 30_000;
const LOAD_TIMEOUT_MS = 90_000;
const RENDERER_TIMEOUT_MS = 15_000;
const SAMPLE_WINDOW_MS = 2_000;
const BodyMapExperience = dynamic(() => import("@/components/body-map/body-map-experience"), { ssr: false });

type PendingRun = Pick<BodyMapQaRun, "runId" | "mode" | "startedAt" | "environment" | "interactions" | "pageErrors"> & { qaCacheKey: string };
type StoredWorkflow = { pending: PendingRun; completedRuns: BodyMapQaRun[]; qaCacheKey: string };

function safeSessionStorage() {
  try { return window.sessionStorage; } catch { return null; }
}

function readStoredWorkflow(): StoredWorkflow | null {
  try {
    const raw = safeSessionStorage()?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<StoredWorkflow>;
    if (!stored.pending || !/^[0-9a-f]{32}$/.test(stored.qaCacheKey ?? "") || stored.pending.qaCacheKey !== stored.qaCacheKey || !Array.isArray(stored.completedRuns)
      || (stored.pending.mode !== "first-load" && stored.pending.mode !== "repeat-load")) return null;
    return stored as StoredWorkflow;
  } catch { return null; }
}

function targetSummary(target: EventTarget | null) {
  if (!(target instanceof Element)) return "unknown";
  const known = target.closest("[data-testid]");
  if (known) return `${known.tagName.toLowerCase()}[data-testid=${known.getAttribute("data-testid")}]`;
  return target.tagName.toLowerCase();
}

function sceneSnapshot() {
  const viewport = document.querySelector<HTMLElement>('[data-testid="glb-viewport"]');
  const performanceNode = document.querySelector<HTMLOutputElement>('[data-testid="runtime-performance"]');
  let renderer: unknown = null;
  try { renderer = performanceNode?.textContent ? JSON.parse(performanceNode.textContent) : null; } catch { renderer = null; }
  const rendererAvailable = viewport?.dataset.rendererAvailable === "true";
  const focusReady = viewport?.dataset.focusReady === "true";
  const sceneLoaded = Boolean(viewport && viewport.dataset.sceneRootUuid && viewport.dataset.sceneRootUuid !== "loading" && rendererAvailable && Number(viewport.dataset.sceneMeshCount) > 0);
  return {
    ready: sceneLoaded && focusReady,
    loaded: sceneLoaded,
    sceneRootUuid: viewport?.dataset.sceneRootUuid ?? null,
    sceneMeshCount: Number(viewport?.dataset.sceneMeshCount ?? 0),
    fallbackActive: viewport?.dataset.fallbackActive === "true",
    assetError: viewport?.dataset.assetError === "true",
    rendererAvailable,
    focusReady,
    renderer,
  };
}

function viewportSnapshot() {
  const root = document.documentElement;
  const vv = window.visualViewport;
  const viewport = document.querySelector<HTMLElement>('[data-testid="glb-viewport"]');
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    visualWidth: vv?.width ?? null,
    visualHeight: vv?.height ?? null,
    devicePixelRatio: window.devicePixelRatio,
    orientation: screen.orientation?.type ?? null,
    documentClientWidth: root.clientWidth,
    documentScrollWidth: root.scrollWidth,
    horizontalOverflowPx: Math.max(0, root.scrollWidth - root.clientWidth),
    bodyScrollWidth: document.body.scrollWidth,
    viewerWidth: viewport?.getBoundingClientRect().width ?? null,
    viewerHeight: viewport?.getBoundingClientRect().height ?? null,
  };
}

function glbResourceEntries() {
  return performance.getEntriesByType("resource")
    .filter((entry) => /\.glb(?:$|[?#])/i.test(entry.name))
    .map((entry) => {
      const resource = entry as PerformanceResourceTiming;
      const candidate = resource as PerformanceResourceTiming & { deliveryType?: string };
      return {
        resourcePath: sanitizeResourcePath(entry.name),
        initiatorType: resource.initiatorType,
        startTimeMs: Number(resource.startTime.toFixed(1)),
        durationMs: Number(resource.duration.toFixed(1)),
        responseEndMs: Number(resource.responseEnd.toFixed(1)),
        transferSize: Number.isFinite(resource.transferSize) ? resource.transferSize : null,
        encodedBodySize: Number.isFinite(resource.encodedBodySize) ? resource.encodedBodySize : null,
        decodedBodySize: Number.isFinite(resource.decodedBodySize) ? resource.decodedBodySize : null,
        deliveryType: candidate.deliveryType ?? null,
        cacheEvidence: classifyGlbCacheEvidence({ transferSize: resource.transferSize, encodedBodySize: resource.encodedBodySize, decodedBodySize: resource.decodedBodySize, deliveryType: candidate.deliveryType }),
      };
    });
}

function frameMetrics() {
  const snapshots = Array.from(document.querySelectorAll<HTMLOutputElement>('[data-testid="runtime-performance"]'));
  let last: Record<string, unknown> | null = null;
  for (const node of snapshots) {
    try { if (node.textContent) last = JSON.parse(node.textContent) as Record<string, unknown>; } catch { /* skip transient output */ }
  }
  return last ?? {};
}

export function BodyMapB2IphoneQaHarness() {
  const [pending, setPending] = useState<PendingRun | null>(null);
  const [runs, setRuns] = useState<BodyMapQaRun[]>([]);
  const [deviceLabel, setDeviceLabel] = useState("");
  const [phase, setPhase] = useState<"welcome" | "running" | "complete" | "error">("welcome");
  const [status, setStatus] = useState("Натисніть «Почати тестування». Анатомія завантажиться лише після цього.");
  const [captureSeconds, setCaptureSeconds] = useState(0);
  const [interactionCount, setInteractionCount] = useState(0);
  const [rafSummary, setRafSummary] = useState<ReturnType<typeof summarizeFrameIntervals>>({ sampleCount: 0, meanMs: null, p50Ms: null, p95Ms: null, maxMs: null });
  const interactionStartRef = useRef(new Map<number, { at: number; x: number; y: number; pointerType: string }>());
  const startingRef = useRef(false);

  useEffect(() => {
    const stored = readStoredWorkflow();
    if (!stored) return;
    const timer = window.setTimeout(() => {
      setRuns(stored.completedRuns);
      setPending(stored.pending);
      setPhase("running");
      setStatus(stored.pending.mode === "repeat-load" ? "Повторний запуск: завантаження тієї самої версійованої анатомії." : "Перший запуск: завантаження анатомії та запис показників.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const armed = pending;
    if (!armed) return;
    const showCapture = window.setTimeout(() => {
      setStatus(armed.mode === "first-load" ? "Перший запуск записується. Торкніться м’яза, покрутіть і змініть масштаб." : "Повторний запуск записується з тим самим URL ресурсу.");
    }, 0);
    const started = performance.now();
    let active = true;
    let rafId = 0;
    let intervalId = 0;
    let sceneReadyAt: number | null = sceneSnapshot().ready ? performance.now() : null;
    let glbResponseEndAt: number | null = null;
    let longTaskObserver: PerformanceObserver | null = null;
    const longTasks: Array<{ startTimeMs: number; durationMs: number }> = [];
    const rafIntervals: number[] = [];
    let previousFrame: number | null = null;
    let sampleWindowUntil = performance.now() + SAMPLE_WINDOW_MS;
    let contextLossEvents = 0;
    let lastViewport = JSON.stringify(viewportSnapshot());
    const viewportSnapshots = [viewportSnapshot()];
    const sceneSnapshots: Array<Record<string, unknown>> = [];
    const rendererSnapshots: Array<Record<string, unknown>> = [];
    const pushError = (kind: string, message: string, stack?: string | null) => {
      armed.pageErrors.push({ atMs: Number((performance.now() - started).toFixed(1)), kind, message: String(message).slice(0, 1000), stack: stack ? String(stack).slice(0, 3000) : null });
    };
    const onError = (event: ErrorEvent) => {
      if (event.target instanceof Element) return;
      pushError("error", event.message || "window error", event.error?.stack ?? null);
    };
    const onRejection = (event: PromiseRejectionEvent) => pushError("unhandledrejection", String(event.reason?.message ?? event.reason));
    const onResourceError = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      pushError("resource-error", `${event.target.tagName.toLowerCase()} resource failed to load`);
    };
    const onPointerDown = (event: PointerEvent) => interactionStartRef.current.set(event.pointerId, { at: performance.now(), x: event.clientX, y: event.clientY, pointerType: event.pointerType });
    const onPointerUp = (event: PointerEvent) => {
      const start = interactionStartRef.current.get(event.pointerId);
      interactionStartRef.current.delete(event.pointerId);
      if (!start) return;
      const bodyMap = document.querySelector<HTMLElement>('[data-testid="body-map-prototype"]');
      if (!bodyMap?.contains(event.target as Node)) return;
      window.setTimeout(() => {
        const latest = sceneSnapshot();
        armed.interactions.push({
          at: new Date().toISOString(),
          pointerType: start.pointerType,
          eventType: event.type,
          target: targetSummary(event.target),
          gestureCompleted: event.type === "pointerup",
          normalizedX: Number((event.clientX / Math.max(1, window.innerWidth)).toFixed(4)),
          normalizedY: Number((event.clientY / Math.max(1, window.innerHeight)).toFixed(4)),
          gestureDurationMs: Number((performance.now() - start.at).toFixed(1)),
          urlAfterSettle: summarizeBodyMapUrl(location.href),
          selectedHeading: document.querySelector('[aria-current="page"]')?.textContent?.trim() ?? null,
          focusReady: latest.focusReady,
          sceneReady: latest.ready,
        });
        setInteractionCount(armed.interactions.length);
      }, 400);
    };
    const onViewportChange = () => {
      const current = viewportSnapshot();
      const next = JSON.stringify(current);
      if (next !== lastViewport) { lastViewport = next; viewportSnapshots.push(current); }
    };
    const onContextLost = () => { contextLossEvents += 1; };
    try {
      longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push({ startTimeMs: Number(entry.startTime.toFixed(1)), durationMs: Number(entry.duration.toFixed(1)) });
      });
      longTaskObserver.observe({ type: "longtask", buffered: true });
    } catch { /* Safari may not expose Long Tasks */ }
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onResourceError, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("resize", onViewportChange, { passive: true });
    window.visualViewport?.addEventListener("resize", onViewportChange, { passive: true });
    document.addEventListener("webglcontextlost", onContextLost, true);
    const record = () => {
      if (!active) return;
      const now = performance.now();
      const elapsed = now - started;
      const scene = sceneSnapshot();
      if (scene.assetError) {
        setCaptureSeconds(0);
        setStatus("Перевірка 3D-моделі завершилася помилкою. Звіт збере доступні дані; можна повторити тест.");
        finish();
      } else if (!scene.rendererAvailable && elapsed >= RENDERER_TIMEOUT_MS) {
        setCaptureSeconds(0);
        setStatus("Браузер не створив WebGL renderer за 15 с. 3D-перевірку зупинено; можна завантажити звіт або повторити.");
        finish();
      } else if (!scene.loaded) {
        setCaptureSeconds(0);
        const hasGlbResponse = performance.getEntriesByType("resource").some((entry) => /\.glb(?:$|[?#])/i.test(entry.name));
        const stage = hasGlbResponse ? "GLB отримано · підготовка 3D-сцени" : "Завантаження версійованої 3D-моделі";
        setStatus(`${stage}. Час очікування ${Math.min(90, Math.floor(elapsed / 1000))} із 90 с; збір почнеться після готовності сцени.`);
        if (elapsed >= LOAD_TIMEOUT_MS) finish();
      } else if (!scene.ready) {
        setCaptureSeconds(0);
        setStatus("Модель завантажена; триває підготовка камери до тесту.");
        if (elapsed >= LOAD_TIMEOUT_MS) finish();
      } else {
        if (sceneReadyAt === null) sceneReadyAt = now;
        const captureElapsed = now - sceneReadyAt;
        const captureRemaining = Math.max(0, Math.ceil((CAPTURE_MS - captureElapsed) / 1000));
        setCaptureSeconds(Math.floor(captureElapsed / 1000));
        setStatus(`${armed.mode === "first-load" ? "Перший запуск" : "Повторний запуск"}: перевірте вибір м’яза, обертання та масштаб. Автоматичне продовження за ${captureRemaining} с.`);
        if (captureElapsed >= CAPTURE_MS) finish();
      }
      const resources = glbResourceEntries();
      glbResponseEndAt = resources.reduce<number | null>((latest, item) => Math.max(latest ?? 0, Number(item.responseEndMs)), null);
      sceneSnapshots.push({ atMs: Number(elapsed.toFixed(1)), ...scene });
      const renderer = frameMetrics();
      if (Object.keys(renderer).length) rendererSnapshots.push({ atMs: Number(elapsed.toFixed(1)), ...renderer });
      if (Math.floor(elapsed / 5000) > Math.floor((elapsed - 1000) / 5000)) sampleWindowUntil = now + SAMPLE_WINDOW_MS;
    };
    const tick = (now: number) => {
      if (!active) return;
      if (previousFrame !== null && now <= sampleWindowUntil) rafIntervals.push(now - previousFrame);
      previousFrame = now;
      rafId = requestAnimationFrame(tick);
    };
    const finish = () => {
      if (!active) return;
      active = false;
      window.cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      longTaskObserver?.disconnect();
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onResourceError, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      document.removeEventListener("webglcontextlost", onContextLost, true);
      const resources = glbResourceEntries();
      const finalScene = sceneSnapshot();
      const finalRun: BodyMapQaRun = {
        ...armed,
        finishedAt: new Date().toISOString(),
        captureComplete: finalScene.ready && sceneReadyAt !== null && performance.now() - sceneReadyAt >= CAPTURE_MS,
        cacheCondition: navigator.serviceWorker?.controller
          ? "unavailable"
          : (() => {
            const evidence = resources.map((item) => String(item.cacheEvidence ?? "unavailable"));
            if (evidence.includes("cache-reported")) return "cache-reported" as const;
            if (evidence.includes("cache-reuse-likely")) return "cache-reuse-likely" as const;
            if (evidence.includes("network-transfer-observed")) return "network-transfer-observed" as const;
            return "unavailable" as const;
          })(),
        environment: { ...armed.environment, browserCacheKeyPolicy: "fresh-random-qaRun-token-reused-for-pair", serviceWorkerControlled: Boolean(navigator.serviceWorker?.controller), userAgent: navigator.userAgent, platform: navigator.platform, language: navigator.language, cookieEnabled: navigator.cookieEnabled, online: navigator.onLine, timeOrigin: performance.timeOrigin },
        viewport: { initial: viewportSnapshots[0], snapshots: viewportSnapshots, final: viewportSnapshot() },
        glbResources: resources,
        scene: {
          firstObservedReadyAfterNavigationMs: sceneReadyAt === null ? null : Number(sceneReadyAt.toFixed(1)),
          latest: finalScene,
          snapshots: sceneSnapshots,
          glbResponseEndMs: glbResponseEndAt,
          approximateResponseEndToSceneReadyMs: glbResponseEndAt === null || sceneReadyAt === null ? null : Number((sceneReadyAt - glbResponseEndAt).toFixed(1)),
          webglContextLossEvents: contextLossEvents,
        },
        frameMetrics: { samples: rendererSnapshots, latest: frameMetrics(), longTasks, longTaskSupport: longTaskObserver !== null },
        browserAnimationFrameCadence: {
          samplingWindowMs: SAMPLE_WINDOW_MS,
          approximateRepeatIntervalMs: 5000,
          ...summarizeFrameIntervals(rafIntervals),
        },
        interactions: armed.interactions,
        pageErrors: armed.pageErrors,
        memory: {
          javascriptHeapBytes: (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? null,
          gpuMemoryBytes: null,
          note: "Safari may not expose JavaScript heap values. Direct GPU-memory bytes are not available to this web page.",
        },
      };
      window.clearTimeout(showCapture);
      setRafSummary(summarizeFrameIntervals(rafIntervals));
      const stored = readStoredWorkflow();
      const completedRuns = [...(stored?.completedRuns ?? []), finalRun];
      if (!finalScene.ready || !finalRun.captureComplete) {
        setRuns(completedRuns);
        setPending(null);
        setPhase("error");
        safeSessionStorage()?.removeItem(STORAGE_KEY);
        setStatus(finalScene.assetError
          ? "Перевірка 3D-моделі завершилася помилкою. Звіт збере доступні дані; можна повторити тест."
          : !finalScene.rendererAvailable
            ? "Браузер не створив WebGL renderer за 15 с. 3D-перевірку зупинено; можна завантажити звіт або повторити."
            : `Етап не завершився коректно за ${Math.round((performance.now() - started) / 1000)} с. Перевірте помилку завантаження й повторіть тест.`);
        return;
      }
      if (armed.mode === "first-load") {
        const warm: PendingRun = {
          ...armed,
          runId: crypto.randomUUID(),
          mode: "repeat-load",
          startedAt: new Date().toISOString(),
          environment: { ...armed.environment, runOrder: 2, cachePolicy: "same-versioned-url-and-same-test-specific-qaRun-key" },
          interactions: [],
          pageErrors: [],
        };
        try {
          const storage = safeSessionStorage();
          if (!storage) throw new Error("session storage unavailable");
          storage.setItem(STORAGE_KEY, JSON.stringify({ pending: warm, completedRuns, qaCacheKey: armed.qaCacheKey } satisfies StoredWorkflow));
          setStatus("Перший запуск завершено. Зараз автоматично почнеться повторний запуск із тією самою версійованою адресою.");
          location.replace(location.pathname);
        } catch {
          setRuns(completedRuns);
          setPending(null);
          setPhase("error");
          setStatus("Не вдалося зберегти перший запуск для автоматичного продовження. Повторіть тестування.");
        }
        return;
      }
      setRuns(completedRuns);
      setPending(null);
      setPhase("complete");
      try { safeSessionStorage()?.removeItem(STORAGE_KEY); } catch { /* the report remains available in memory */ }
      const firstRun = completedRuns.find((run) => run.mode === "first-load");
      const repeatCacheStatus = finalRun.cacheCondition === "cache-reported" || finalRun.cacheCondition === "cache-reuse-likely"
        ? "Повторне використання кешу зафіксовано."
        : finalRun.cacheCondition === "network-transfer-observed"
          ? "У повторному запуску модель знову передано мережею; використання кешу не підтверджено."
          : "Дані про кеш повторного запуску недоступні.";
      const firstCacheStatus = firstRun?.cacheCondition === "network-transfer-observed"
        ? "Першу передачу моделі мережею зафіксовано."
        : "Перша передача: дані кешу недоступні або вказують на кеш.";
      setStatus(`Обидва запуски завершено. ${firstCacheStatus} ${repeatCacheStatus} Записано GLB-ресурсів: ${resources.length}. Завантажте звіт JSON.`);
    };
    const begin = () => { rafId = requestAnimationFrame(tick); intervalId = window.setInterval(record, 1000); record(); };
    begin();
    return () => {
      active = false;
      window.clearTimeout(showCapture);
      window.cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      longTaskObserver?.disconnect();
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onResourceError, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      document.removeEventListener("webglcontextlost", onContextLost, true);
    };
  }, [pending]);

  function startWorkflow() {
    if (startingRef.current || pending || phase === "running") return;
    startingRef.current = true;
    setInteractionCount(0);
    const run: PendingRun = {
      runId: crypto.randomUUID(), mode: "first-load", startedAt: new Date().toISOString(), qaCacheKey: crypto.randomUUID().replaceAll("-", ""),
      environment: { runOrder: 1, cachePolicy: "fresh-random-qaRun-key-then-same-url-repeat" },
      interactions: [], pageErrors: [],
    };
    try {
      const storage = safeSessionStorage();
      if (!storage) throw new Error("session storage unavailable");
      storage.setItem(STORAGE_KEY, JSON.stringify({ pending: run, completedRuns: [], qaCacheKey: run.qaCacheKey } satisfies StoredWorkflow));
      setPending(run);
      setPhase("running");
      setStatus("Готуємо перший запуск анатомії…");
    } catch {
      startingRef.current = false;
      setPhase("error");
      setStatus("Safari не дозволив зберегти стан тесту. Перевірте приватний режим або налаштування сховища й натисніть «Почати знову».");
    }
  }

  function retryWorkflow() {
    setPending(null);
    setRuns([]);
    setInteractionCount(0);
    setPhase("welcome");
    setStatus("Готово до нового послідовного тесту.");
    try { safeSessionStorage()?.removeItem(STORAGE_KEY); } catch { /* a retry starts from clean in-memory state */ }
    startingRef.current = false;
  }

  function downloadReport() {
    const report = buildBodyMapQaReport({ exportedAt: new Date().toISOString(), targetDeviceLabel: deviceLabel, runs });
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `bodycast-b2-iphone-safari-${new Date().toISOString().replaceAll(":", "-")}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Звіт JSON завантажено: запусків — ${runs.length}.`);
  }

  return <>
    {phase === "welcome" && <main className={styles.welcome} aria-labelledby="qa-title">
      <section className={styles.card}>
        <p className={styles.eyebrow}>BodyCast · перевірка iPhone</p>
        <h1 id="qa-title">Перевірка 3D-карти тіла</h1>
        <p className={styles.lead}>Натисніть один раз: тест сам виконає перший запуск і повторний із тією самою адресою моделі, а потім збере один JSON-звіт.</p>
        <ol className={styles.instructions}>
          <li><strong>Поверніть модель:</strong> перетягніть одним пальцем.</li>
          <li><strong>Змініть масштаб:</strong> зведіть або розведіть два пальці.</li>
          <li><strong>Виберіть м’яз:</strong> торкніться його на моделі; обидві сторони підсвітяться разом.</li>
          <li>Перевіряйте модель упродовж індикатора часу. Наступний етап почнеться автоматично.</li>
        </ol>
        <p className={styles.cacheNote}>Для кожного тесту створюється новий браузерний cache key; повторний запуск використовує той самий URL. Звіт покаже виміряну передачу або повторне використання кешу окремо, без припущень про CDN.</p>
        <button className={styles.primary} onClick={startWorkflow}>Почати тестування</button>
        <p className={styles.status} role="status">{status}</p>
      </section>
    </main>}
    {phase === "running" && <>
      <BodyMapExperience delivery="public" qaCacheKey={pending?.qaCacheKey} />
      <div className={styles.runBar} aria-label="Стан тестування">
        <p role="status">{status}<span>{pending?.mode === "first-load" ? "Перший запуск" : "Повторний запуск"} · збір {captureSeconds}/30 с · взаємодій: {interactionCount} · RAF p95 {rafSummary.p95Ms ?? "—"} мс</span></p>
      </div>
    </>}
    {(phase === "complete" || phase === "error") && <main className={styles.welcome}>
      <section className={styles.card}>
        <p className={styles.eyebrow}>BodyCast · результат</p>
        <h1>{phase === "complete" ? "Тестування завершено" : "Потрібен повторний запуск"}</h1>
        <p className={styles.status} role="status">{status}</p>
        <label className={styles.deviceLabel}>Мітка пристрою (необов’язково)<input value={deviceLabel} onChange={(event) => setDeviceLabel(event.target.value)} autoComplete="off" placeholder="Наприклад, iPhone 15 · Safari" /></label>
        <p className={styles.cacheNote}>Звіт містить зібрані показники, помилки та обмеження браузерного вимірювання. Емулятор не підтверджує фізичний iPhone.</p>
        <div className={styles.resultActions}>
          {(phase === "complete" || runs.length > 0) && <button className={styles.primary} onClick={downloadReport}>Завантажити звіт JSON</button>}
          {phase === "error" && <button className={styles.secondary} onClick={retryWorkflow}>Почати знову</button>}
        </div>
      </section>
    </main>}
  </>;
}
