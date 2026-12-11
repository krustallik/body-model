"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import { expandUpcE, productBarcodeFromQr } from "@/modules/food-catalog/product-barcode";
import styles from "./diary.module.css";

type Props = { locale: Locale; onClose: () => void; onCode: (code: string) => void };

export function BarcodeScanner({ locale, onClose, onCode }: Props) {
  const uk = locale === "uk";
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState(uk ? "Підключаємо камеру…" : "Starting camera…");
  const [error, setError] = useState("");
  const [manualCode, setManualCode] = useState("");
  const onCodeRef = useRef(onCode);
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => { dialogRef.current?.querySelector<HTMLElement>("button, input")?.focus(); }, []);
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
        controls = await reader.decodeFromVideoDevice(undefined, videoElement, (result, scanError) => {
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
        });
        if (active) setStatus(uk ? "Наведіть камеру на EAN або UPC на упаковці." : "Point the camera at the EAN or UPC on the package.");
        else controls.stop();
      } catch (cause) {
        if (!active) return;
        const name = cause instanceof Error ? cause.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") setError(uk ? "Дозвольте доступ до камери або введіть штрихкод вручну." : "Allow camera access or enter the barcode manually.");
        else if (name === "NotFoundError" || name === "NotReadableError") setError(uk ? "Камера недоступна. Введіть штрихкод вручну." : "Camera unavailable. Enter the barcode manually.");
        else setError(cause instanceof Error ? cause.message : (uk ? "Сканер недоступний. Введіть штрихкод вручну." : "Scanner unavailable. Enter the barcode manually."));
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

  function submitManual(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (/^\d{8,14}$/.test(manualCode)) onCodeRef.current(manualCode);
    else setError(uk ? "Введіть 8–14 цифр штрихкоду." : "Enter an 8–14 digit barcode.");
  }

  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="scanner-title" onKeyDown={(event) => { if (event.key === "Escape") onClose(); if (event.key === "Tab") { const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")); const first = controls[0]; const last = controls.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } }}>
        <div className={styles.dialogHeader}><div><h2 id="scanner-title">{uk ? "Сканер штрихкодів" : "Barcode scanner"}</h2><p>{uk ? "Камера працює лише поки відкрите це вікно." : "Camera runs only while this window is open."}</p></div><button type="button" className={styles.closeButton} onClick={onClose} aria-label={uk ? "Закрити сканер" : "Close scanner"}>×</button></div>
        <div className={styles.cameraFrame}><video ref={videoRef} autoPlay muted playsInline aria-label={uk ? "Зображення з камери для сканування штрихкоду" : "Camera view for scanning a barcode"} /><span className={styles.scanGuide} aria-hidden="true" /></div>
        <p className={styles.status} role="status">{status}</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <form className={styles.scannerManual} onSubmit={submitManual}><label htmlFor="scanner-manual-code">{uk ? "Введіть штрихкод вручну" : "Enter barcode manually"}</label><div><input id="scanner-manual-code" inputMode="numeric" autoComplete="off" value={manualCode} onChange={(event) => setManualCode(event.target.value.replace(/\D/g, "").slice(0, 14))} placeholder="EAN / UPC" /><button className={styles.primaryButton} type="submit">{uk ? "Знайти" : "Look up"}</button></div></form>
      </section>
    </div>
  );
}
