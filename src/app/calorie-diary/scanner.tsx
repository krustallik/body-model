"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import { expandUpcE, productBarcodeFromQr } from "@/modules/food-catalog/product-barcode";
import styles from "./diary.module.css";

type Props = { locale: Locale; onClose: () => void; onCode: (code: string) => void };

// The back camera at a resolution where a barcode is sharp. Without these the browser picks any camera (on phones often the wide one, which cannot focus close up).
const BACK_CAMERA: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
};
const BACK_CAMERA_SIMPLE: MediaStreamConstraints = { audio: false, video: { facingMode: { ideal: "environment" } } };

// Asks the camera to keep focusing where the browser allows it (Chrome on Android does; iPhone Safari does not expose it).
function keepFocusing(video: HTMLVideoElement): void {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[] }) | undefined;
  if (!track || !capabilities?.focusMode?.includes("continuous")) return;
  void track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => undefined);
}

export function BarcodeScanner({ locale, onClose, onCode }: Props) {
  const uk = locale === "uk";
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState(uk ? "Підключаємо камеру…" : "Starting camera…");
  const [error, setError] = useState("");
  const onCodeRef = useRef(onCode);
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => { dialogRef.current?.querySelector<HTMLElement>("button")?.focus(); }, []);
  useEffect(() => { onCodeRef.current = onCode; }, [onCode]);

  useEffect(() => {
    let active = true;
    let scanned = false;
    let controls: { stop: () => void } | null = null;
    const videoElement = videoRef.current;
    queueMicrotask(() => { if (active) { setError(""); setStatus(uk ? "Підключаємо камеру…" : "Starting camera…"); } });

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
        keepFocusing(videoElement);
        if (active) setStatus(uk ? "Наведіть камеру на EAN або UPC на упаковці." : "Point the camera at the EAN or UPC on the package.");
        else controls.stop();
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
        <div className={styles.cameraFrame}><video ref={videoRef} autoPlay muted playsInline aria-label={uk ? "Зображення з камери для сканування штрихкоду" : "Camera view for scanning a barcode"} /><span className={styles.scanGuide} aria-hidden="true" /></div>
        <p className={styles.status} role="status">{status}</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </section>
    </div>
  );
}
