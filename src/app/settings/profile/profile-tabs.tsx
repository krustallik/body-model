"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./profile-tabs.module.css";

type TabItem = { key: string; label: string };

// Section tabs. When they do not fit the width (phones), a fade with a chevron shows on the side that has more
// tabs, so it is clear the row scrolls. Tapping the chevron scrolls that way.
export function ProfileTabs({ items, active, onSelect, label, moreLabel }: {
  items: readonly TabItem[]; active: string; onSelect: (key: string) => void; label: string; moreLabel: { before: string; after: string };
}) {
  const rowRef = useRef<HTMLElement>(null);
  const [more, setMore] = useState({ before: false, after: false });

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const update = () => {
      const max = row.scrollWidth - row.clientWidth;
      setMore({ before: row.scrollLeft > 4, after: row.scrollLeft < max - 4 });
    };
    row.addEventListener("scroll", update, { passive: true });
    // The observer also reports the initial size, so the hints are right on first paint and after a resize.
    // Without ResizeObserver (old browsers, jsdom) the window resize event stands in for it.
    if (typeof ResizeObserver === "undefined") {
      const frame = window.requestAnimationFrame(update);
      window.addEventListener("resize", update);
      return () => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener("resize", update);
        row.removeEventListener("scroll", update);
      };
    }
    const observer = new ResizeObserver(update);
    observer.observe(row);
    return () => {
      row.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [items.length]);

  // The chosen tab stays in view when it changes.
  useEffect(() => {
    rowRef.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [active]);

  function scrollRow(direction: -1 | 1) {
    const row = rowRef.current;
    row?.scrollBy({ left: direction * row.clientWidth * 0.6, behavior: "smooth" });
  }

  return (
    <div className={styles.wrap}>
      <nav ref={rowRef} className={styles.tabs} aria-label={label}>
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.key === active ? styles.tabActive : styles.tab}
            aria-pressed={item.key === active}
            onClick={() => onSelect(item.key)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {more.before && <button type="button" className={`${styles.hint} ${styles.hintBefore}`} onClick={() => scrollRow(-1)} aria-label={moreLabel.before} tabIndex={-1}>‹</button>}
      {more.after && <button type="button" className={`${styles.hint} ${styles.hintAfter}`} onClick={() => scrollRow(1)} aria-label={moreLabel.after} tabIndex={-1}>›</button>}
    </div>
  );
}
