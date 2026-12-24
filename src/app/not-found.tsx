"use client";

import Link from "next/link";
import styles from "@/components/module-gate.module.css";
import { useI18n } from "@/i18n/i18n-provider";

export default function NotFound() {
  const uk = useI18n().locale === "uk";
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <h1>{uk ? "Такої сторінки немає" : "Page not found"}</h1>
        <p>{uk ? "Адреса змінилася або в ній помилка. Ваші дані на місці." : "The address has changed or has a typo. Your data is safe."}</p>
        <Link href="/dashboard">{uk ? "Відкрити огляд дня" : "Open the dashboard"}</Link>
      </section>
    </main>
  );
}
