import type { ReactNode } from "react";

export type FeatureIconName = "phone" | "lock" | "scale" | "walk" | "moon" | "heart" | "food" | "barbell" | "work";

// Outline icons on a 24px grid. Decorative: the label next to each one carries the meaning.
const PATHS: Record<FeatureIconName, ReactNode> = {
  phone: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2" />
      <path d="M11 18h2" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  scale: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 10a4 4 0 0 1 8 0" />
      <path d="M12 10l1.8-2" />
    </>
  ),
  walk: (
    <>
      <circle cx="13" cy="4" r="1" />
      <path d="M7 21l3-4" />
      <path d="M16 21l-2-4-3-3 1-6" />
      <path d="M6 12l2-3 4-1 3 3 3 1" />
    </>
  ),
  moon: <path d="M12 3a7.5 7.5 0 0 0 7.9 12.4A9 9 0 1 1 12 3z" />,
  heart: (
    <>
      <path d="M19.5 13.6L12 21l-2.9-2.9M3 10.1a5 5 0 0 1 9-3 5 5 0 1 1 7.5 6.5" />
      <path d="M3 13h2l2 3 2-6 1 3h3" />
    </>
  ),
  food: (
    <>
      <path d="M19 3v12h-5c0-3.7.2-7.4 5-12z" />
      <path d="M19 15v6h-1v-6" />
      <path d="M8 4v17M5 4v3a3 3 0 1 0 6 0V4" />
    </>
  ),
  barbell: (
    <>
      <path d="M2 12h1M22 12h-1M9 12h6" />
      <path d="M6 8H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
      <path d="M6 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z" />
      <path d="M15 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-1a1 1 0 0 0-1 1z" />
      <path d="M18 8h2a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2" />
    </>
  ),
  work: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2" />
      <path d="M3 12h18" />
    </>
  ),
};

export function FeatureIcon({ name, size = 20 }: { name: FeatureIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
