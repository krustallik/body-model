"use client";

import { useEffect, useRef, useState } from "react";
import {
  buildBodyMapQaReport,
  classifyGlbCacheEvidence,
  summarizeFrameIntervals,
  type BodyMapQaRun,
} from "@/modules/body-map/b2-iphone-qa-report";
import styles from "./b2-iphone-qa-harness.module.css";

const STORAGE_KEY = "bodycast-b2-iphone-qa-run-v1";
const CAPTURE_MS = 60_000;
const SAMPLE_WINDOW_MS = 2_000;

type PendingRun = Pick<BodyMapQaRun, "runId" | "mode" | "startedAt" | "environment" | "interactions" | "pageErrors">;

function safeSessionStorage() {
  try { return window.sessionStorage; } catch { return null; }
}

function readPendingRun(): PendingRun | null {
  try {
    const raw = safeSessionStorage()?.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PendingRun;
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
  const canvas = viewport?.querySelector("canvas") ?? null;
  const performanceNode = document.querySelector<HTMLOutputElement>('[data-testid="runtime-performance"]');
  let renderer: unknown = null;
  try { renderer = performanceNode?.textContent ? JSON.parse(performanceNode.textContent) : null; } catch { renderer = null; }
  return {
    ready: Boolean(viewport && viewport.dataset.sceneRootUuid && viewport.dataset.sceneRootUuid !== "loading"),
    sceneRootUuid: viewport?.dataset.sceneRootUuid ?? null,
    sceneMeshCount: Number(viewport?.dataset.sceneMeshCount ?? 0),
    fallbackActive: viewport?.dataset.fallbackActive === "true",
    rendererAvailable: viewport?.dataset.rendererAvailable === "true",
    focusReady: viewport?.dataset.focusReady === "true",
    glContextAvailable: Boolean(canvas?.getContext("webgl2") || canvas?.getContext("webgl")),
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
        url: entry.name,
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
  const [deviceLabel, setDeviceLabel] = useState("iPhone 14 Pro · Safari");
  const [candidateSha, setCandidateSha] = useState(process.env.NEXT_PUBLIC_BODYCAST_CANDIDATE_SHA ?? "not-provided");
  const [isOpen, setIsOpen] = useState(true);
  const [status, setStatus] = useState("Ready. Arm a cold or warm run to reload and record the page.");
  const [captureSeconds, setCaptureSeconds] = useState(0);
  const [currentViewport, setCurrentViewport] = useState<Record<string, unknown> | null>(null);
  const [rafSummary, setRafSummary] = useState<ReturnType<typeof summarizeFrameIntervals>>({ sampleCount: 0, meanMs: null, p50Ms: null, p95Ms: null, maxMs: null });
  const interactionStartRef = useRef(new Map<number, { at: number; x: number; y: number; pointerType: string }>());

  useEffect(() => {
    const armed = readPendingRun();
    if (!armed) return;
    const showCapture = window.setTimeout(() => {
      setPending(armed);
      setCurrentViewport(viewportSnapshot());
      setStatus("Capture running. Exercise the Body Map, resize only if part of the protocol, then finish and export.");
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
    let observedCanvas: HTMLCanvasElement | null = null;
    let lastViewport = JSON.stringify(viewportSnapshot());
    const viewportSnapshots = [viewportSnapshot()];
    const sceneSnapshots: Array<Record<string, unknown>> = [];
    const rendererSnapshots: Array<Record<string, unknown>> = [];
    const pushError = (kind: string, message: string, stack?: string | null) => {
      armed.pageErrors.push({ atMs: Number((performance.now() - started).toFixed(1)), kind, message: String(message).slice(0, 1000), stack: stack ? String(stack).slice(0, 3000) : null });
    };
    const onError = (event: ErrorEvent) => pushError("error", event.message || "window error", event.error?.stack ?? null);
    const onRejection = (event: PromiseRejectionEvent) => pushError("unhandledrejection", String(event.reason?.message ?? event.reason));
    const onConsoleError = (event: ErrorEvent) => pushError("resource-error", event.message || "resource load error");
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
          normalizedX: Number((event.clientX / Math.max(1, window.innerWidth)).toFixed(4)),
          normalizedY: Number((event.clientY / Math.max(1, window.innerHeight)).toFixed(4)),
          gestureDurationMs: Number((performance.now() - start.at).toFixed(1)),
          urlAfterSettle: `${location.pathname}${location.search}`,
          selectedHeading: document.querySelector('[aria-current="page"]')?.textContent?.trim() ?? null,
          focusReady: latest.focusReady,
          sceneReady: latest.ready,
        });
      }, 400);
    };
    const onViewportChange = () => {
      const current = viewportSnapshot();
      const next = JSON.stringify(current);
      if (next !== lastViewport) { lastViewport = next; viewportSnapshots.push(current); }
    };
    const onContextLost = (event: Event) => { event.preventDefault(); contextLossEvents += 1; };
    const observeCanvas = () => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="glb-viewport"] canvas');
      if (canvas === observedCanvas) return;
      observedCanvas?.removeEventListener("webglcontextlost", onContextLost);
      observedCanvas = canvas;
      observedCanvas?.addEventListener("webglcontextlost", onContextLost);
    };
    const observer = new MutationObserver(() => {
      observeCanvas();
      const snapshot = sceneSnapshot();
      if (snapshot.ready && sceneReadyAt === null) sceneReadyAt = performance.now();
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    try {
      longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push({ startTimeMs: Number(entry.startTime.toFixed(1)), durationMs: Number(entry.duration.toFixed(1)) });
      });
      longTaskObserver.observe({ type: "longtask", buffered: true });
    } catch { /* Safari may not expose Long Tasks */ }
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onConsoleError, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("resize", onViewportChange, { passive: true });
    window.visualViewport?.addEventListener("resize", onViewportChange, { passive: true });
    const record = () => {
      if (!active) return;
      const now = performance.now();
      const elapsed = now - started;
      setCaptureSeconds(Math.floor(elapsed / 1000));
      setCurrentViewport(viewportSnapshot());
      const scene = sceneSnapshot();
      if (scene.ready && sceneReadyAt === null) sceneReadyAt = now;
      const resources = glbResourceEntries();
      glbResponseEndAt = resources.reduce<number | null>((latest, item) => Math.max(latest ?? 0, Number(item.responseEndMs)), null);
      sceneSnapshots.push({ atMs: Number(elapsed.toFixed(1)), ...scene });
      const renderer = frameMetrics();
      if (Object.keys(renderer).length) rendererSnapshots.push({ atMs: Number(elapsed.toFixed(1)), ...renderer });
      if (Math.floor(elapsed / 5000) > Math.floor((elapsed - 1000) / 5000)) sampleWindowUntil = now + SAMPLE_WINDOW_MS;
      if (elapsed >= CAPTURE_MS) finish();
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
      observer.disconnect();
      longTaskObserver?.disconnect();
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onConsoleError, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      window.removeEventListener("bodycast-b2-finish-capture", finishCapture);
      observedCanvas?.removeEventListener("webglcontextlost", onContextLost);
      const resources = glbResourceEntries();
      const finalScene = sceneSnapshot();
      const finalRun: BodyMapQaRun = {
        ...armed,
        finishedAt: new Date().toISOString(),
        captureComplete: true,
        environment: { ...armed.environment, userAgent: navigator.userAgent, platform: navigator.platform, language: navigator.language, cookieEnabled: navigator.cookieEnabled, online: navigator.onLine, timeOrigin: performance.timeOrigin },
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
      setRuns((existing) => [...existing, finalRun]);
      setPending(null);
      window.clearTimeout(showCapture);
      safeSessionStorage()?.removeItem(STORAGE_KEY);
      setRafSummary(summarizeFrameIntervals(rafIntervals));
      setStatus(`Capture saved (${Math.round((performance.now() - started) / 1000)} s, ${resources.length} GLB resource entries).`);
    };
    observeCanvas();
    const finishCapture = () => finish();
    window.addEventListener("bodycast-b2-finish-capture", finishCapture);
    const begin = () => { rafId = requestAnimationFrame(tick); intervalId = window.setInterval(record, 1000); record(); };
    begin();
    return () => {
      active = false;
      window.clearTimeout(showCapture);
      window.cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      observer.disconnect();
      longTaskObserver?.disconnect();
      observedCanvas?.removeEventListener("webglcontextlost", onContextLost);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onConsoleError, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      window.removeEventListener("bodycast-b2-finish-capture", finishCapture);
    };
  }, []);

  function armRun(mode: "cold" | "warm") {
    if (mode === "cold" && !window.confirm("For a valid cold run, clear this site's Safari cache first using Web Inspector > Develop > Empty Caches. This page cannot verify cache clearing. Continue and self-attest?")) return;
    const run: PendingRun = {
      runId: crypto.randomUUID(), mode, startedAt: new Date().toISOString(),
      environment: { cacheClearingSelfAttested: mode === "cold", candidateSha: candidateSha.trim() || "not-provided" },
      interactions: [], pageErrors: [],
    };
    safeSessionStorage()?.setItem(STORAGE_KEY, JSON.stringify(run));
    location.reload();
  }

  function downloadReport() {
    const report = buildBodyMapQaReport({ exportedAt: new Date().toISOString(), candidateSha, targetDeviceLabel: deviceLabel, runs });
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `bodycast-b2-iphone-safari-${new Date().toISOString().replaceAll(":", "-")}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Downloaded report with ${runs.length} completed run${runs.length === 1 ? "" : "s"}.`);
  }

  if (!isOpen) return <button className={styles.launcher} aria-label="Open B2 iPhone QA tools" onClick={() => setIsOpen(true)}>QA</button>;
  return <aside className={styles.panel} aria-label="B2 iPhone Safari QA harness">
    <header className={styles.header}><strong>B2 iPhone QA</strong><button className={styles.close} onClick={() => setIsOpen(false)} aria-label="Minimize QA tools">−</button></header>
    <label>Candidate SHA<input value={candidateSha} onChange={(event) => setCandidateSha(event.target.value)} autoComplete="off" /></label>
    <label>Device label<input value={deviceLabel} onChange={(event) => setDeviceLabel(event.target.value)} autoComplete="off" /></label>
    <div className={styles.actions}>
      <button onClick={() => armRun("cold")} disabled={Boolean(pending)}>Arm cold run</button>
      <button onClick={() => armRun("warm")} disabled={Boolean(pending)}>Arm warm run</button>
      <button onClick={() => window.dispatchEvent(new Event("bodycast-b2-finish-capture"))} disabled={!pending}>Finish capture</button>
      <button onClick={downloadReport} disabled={runs.length === 0}>Download JSON ({runs.length})</button>
    </div>
    <p role="status">{status}</p>
    {pending && <p>Recording {pending.mode} run · {captureSeconds}s · RAF p95 {rafSummary.p95Ms ?? "—"} ms</p>}
    {currentViewport && <details><summary>Current viewport</summary><pre>{JSON.stringify(currentViewport, null, 2)}</pre></details>}
    <p className={styles.note}>Cache evidence is browser-reported or inferred. Scene-ready time includes parse/render. GPU memory bytes are not available in Safari web content.</p>
  </aside>;
}
