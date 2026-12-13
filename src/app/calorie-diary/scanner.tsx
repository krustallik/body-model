"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import { expandUpcE, productBarcodeFromQr } from "@/modules/food-catalog/product-barcode";
import styles from "./diary.module.css";

type Props = { locale: Locale; onClose: () => void; onCode: (code: string) => void };

// Where the camera exposes zoom, scanning starts at this level so the picture does not jump after it appears.
const ZOOM_TARGET = 2;
// pending: the video stays hidden. hardware: the camera itself zoomed. digital: the page magnifies the picture instead.
type ZoomMode = "pending" | "hardware" | "digital";

// The back camera at a resolution where a barcode is sharp. Without these the browser picks any camera (on phones often the wide one, which cannot focus close up).
const BACK_CAMERA: MediaStreamConstraints = {
  audio: false,
  // The advanced zoom set is skipped by cameras that do not support zoom; it never fails the request.
  video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }, advanced: [{ zoom: ZOOM_TARGET } as MediaTrackConstraintSet] },
};
const BACK_CAMERA_SIMPLE: MediaStreamConstraints = { audio: false, video: { facingMode: { ideal: "environment" } } };

// Puts the camera at 2x and asks it to keep focusing where the browser allows it (Chrome on Android does; iPhone Safari does not
// expose it). One call for both: a later applyConstraints replaces an earlier one, so separate calls could drop the zoom.
// Returns "hardware" when the camera zoomed itself (sharper, and what the barcode reader sees), otherwise "digital".
async function configureCamera(video: HTMLVideoElement): Promise<ZoomMode> {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[]; zoom?: { min: number; max: number } }) | undefined;
  if (!track || !capabilities) return "digital";
  const range = capabilities.zoom;
  const level = range && range.max >= ZOOM_TARGET ? Math.max(ZOOM_TARGET, range.min) : null;
  const advanced: MediaTrackConstraintSet[] = [];
  if (level !== null) advanced.push({ zoom: level } as MediaTrackConstraintSet);
  if (capabilities.focusMode?.includes("continuous")) advanced.push({ focusMode: "continuous" } as MediaTrackConstraintSet);
  if (advanced.length === 0) return "digital";
  try {
    await track.applyConstraints({ advanced });
  } catch {
    return "digital";
  }
  return level === null ? "digital" : "hardware";
}

// Draws the middle square of the camera picture onto the canvas, and calls onReady once it is worth showing. The video element
// itself is never shown: iOS Safari first lays a playing video out letterboxed (black bars at the sides) and only a moment later
// switches to cover, which was visible as a jump. A canvas has no second step. It is revealed only after the zoom is reached and
// the picture size has stopped changing, so what appears first is already the final view.
function mirrorToCanvas(video: HTMLVideoElement, canvas: HTMLCanvasElement, mode: ZoomMode, onReady: () => void): () => void {
  const context = canvas.getContext("2d");
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  const magnify = mode === "digital" ? ZOOM_TARGET : 1;
  const startedAt = performance.now();
  let changedAt = startedAt;
  let lastKey = "";
  let drawn = 0;
  let revealed = false;
  let stopped = false;
  let frame = 0;
  const step = () => {
    if (stopped) return;
    frame = requestAnimationFrame(step);
    if (!context || video.readyState < 2 || video.videoWidth === 0) return;
    const pixels = Math.max(1, Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
    if (canvas.width !== pixels || canvas.height !== pixels) {
      canvas.width = pixels;
      canvas.height = pixels;
    }
    const side = Math.min(video.videoWidth, video.videoHeight) / magnify;
    context.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, pixels, pixels);
    drawn += 1;
    if (revealed) return;
    const zoomNow = (track?.getSettings() as (MediaTrackSettings & { zoom?: number }) | undefined)?.zoom;
    const key = `${video.videoWidth}x${video.videoHeight}@${zoomNow ?? ""}`;
    const now = performance.now();
    if (key !== lastKey) {
      lastKey = key;
      changedAt = now;
      drawn = 0;
      return;
    }
    const zoomReached = mode !== "hardware" || zoomNow === undefined || zoomNow >= ZOOM_TARGET - 0.05;
    // The time limit keeps a camera that never settles from staying hidden.
    if ((zoomReached && drawn >= 3 && now - changedAt >= 350) || now - startedAt >= 3000) {
      revealed = true;
      onReady();
    }
  };
  frame = requestAnimationFrame(step);
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
  };
}

export function BarcodeScanner({ locale, onClose, onCode }: Props) {
  const uk = locale === "uk";
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState(uk ? "Підключаємо камеру…" : "Starting camera…");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const onCodeRef = useRef(onCode);
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => { dialogRef.current?.querySelector<HTMLElement>("button")?.focus(); }, []);
  useEffect(() => { onCodeRef.current = onCode; }, [onCode]);

  useEffect(() => {
    let active = true;
    let scanned = false;
    let controls: { stop: () => void } | null = null;
    const videoElement = videoRef.current;
    const canvasElement = canvasRef.current;
    let stopMirror: (() => void) | null = null;
    queueMicrotask(() => { if (active) { setError(""); setReady(false); setStatus(uk ? "Підключаємо камеру…" : "Starting camera…"); } });

    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error(uk ? "Браузер не підтримує доступ до камери." : "This browser does not support camera access.");
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import("@zxing/browser"),
          import("@zxing/library"),
        ]);
        if (!active || !videoElement) return;
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.QR_CODE]);
        // Also tries the picture turned 90 degrees, so a barcode held sideways reads like an upright one.
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 180, delayBetweenScanSuccess: 800 });
        const handle: Parameters<typeof reader.decodeFromVideoDevice>[2] = (result, scanError) => {
          if (!active || scanned) return;
          if (result) {
            if (result.getBarcodeFormat() === BarcodeFormat.QR_CODE) {
              const code = productBarcodeFromQr(result.getText());
              if (code) {
                scanned = true;
                onCodeRef.current(code);
              } else {
                setStatus(uk ? "У QR-коді не знайдено GTIN продукту. Спробуйте штрихкод на упаковці." : "No product GTIN was found in this QR code. Try the barcode on the package.");
              }
              return;
            }
            const rawCode = result.getText();
            const code = result.getBarcodeFormat() === BarcodeFormat.UPC_E
              ? expandUpcE(rawCode) ?? rawCode
              : rawCode;
            if (/^\d{8,14}$/.test(code)) {
              scanned = true;
              onCodeRef.current(code);
            }
            else setStatus(uk ? "Не вдалося прочитати цифри штрихкоду. Спробуйте ще раз." : "Could not read the barcode digits. Try again.");
          } else if (scanError && scanError.name !== "NotFoundException" && scanError.name !== "ChecksumException" && scanError.name !== "FormatException") {
            setError(uk ? "Не вдалося прочитати код із камери." : "Could not read a code from the camera.");
          }
        };
        try {
          controls = await reader.decodeFromConstraints(BACK_CAMERA, videoElement, handle);
        } catch (cause) {
          // A phone that cannot give that resolution still gets its back camera.
          if (!(cause instanceof Error) || cause.name !== "OverconstrainedError") throw cause;
          controls = await reader.decodeFromConstraints(BACK_CAMERA_SIMPLE, videoElement, handle);
        }
        // The timeout keeps a camera that never answers from staying hidden.
        const zoomMode = await Promise.race([configureCamera(videoElement), new Promise<ZoomMode>((resolve) => { setTimeout(() => resolve("digital"), 1500); })]);
        if (!active || !canvasElement) {
          controls.stop();
          return;
        }
        const readyStatus = uk ? "Наведіть камеру на EAN або UPC на упаковці." : "Point the camera at the EAN or UPC on the package.";
        stopMirror = mirrorToCanvas(videoElement, canvasElement, zoomMode, () => {
          if (!active) return;
          setReady(true);
          setStatus(readyStatus);
        });
      } catch (cause) {
        if (!active) return;
        const name = cause instanceof Error ? cause.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") setError(uk ? "Дозвольте доступ до камери, щоб сканувати штрихкод." : "Allow camera access to scan a barcode.");
        else if (name === "NotFoundError" || name === "NotReadableError") setError(uk ? "Камера недоступна. Перевірте, чи її не використовує інший застосунок." : "Camera unavailable. Check that another app is not using it.");
        else setError(cause instanceof Error ? cause.message : (uk ? "Сканер недоступний." : "Scanner unavailable."));
      }
    })();

    return () => {
      active = false;
      stopMirror?.();
      controls?.stop();
      const stream = videoElement?.srcObject;
      if (stream instanceof MediaStream) stream.getTracks().forEach((track) => track.stop());
      if (videoElement) videoElement.srcObject = null;
    };
  }, [uk]);

  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="scanner-title" onKeyDown={(event) => { if (event.key === "Escape") onClose(); if (event.key === "Tab") { const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")); const first = controls[0]; const last = controls.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } }}>
        <div className={styles.dialogHeader}><div><h2 id="scanner-title">{uk ? "Сканер штрихкодів" : "Barcode scanner"}</h2><p>{uk ? "Камера працює лише поки відкрите це вікно." : "Camera runs only while this window is open."}</p></div><button type="button" className={styles.closeButton} onClick={onClose} aria-label={uk ? "Закрити сканер" : "Close scanner"}>×</button></div>
        <div className={styles.cameraFrame}><video ref={videoRef} autoPlay muted playsInline aria-hidden="true" /><canvas ref={canvasRef} data-ready={ready} role="img" aria-label={uk ? "Зображення з камери для сканування штрихкоду" : "Camera view for scanning a barcode"} /><span className={styles.scanGuide} aria-hidden="true" /></div>
        <p className={styles.status} role="status">{status}</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </section>
    </div>
  );
}
