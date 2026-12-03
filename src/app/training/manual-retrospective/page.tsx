import type { Metadata } from "next";
import { Suspense } from "react";
import { ManualRetrospectiveClient } from "./manual-retrospective-client";

export const metadata: Metadata = {
  title: "Manual Training Entry · BodyCast",
  description: "Record a date-only historical training diary entry.",
};

export default function ManualRetrospectivePage() {
  return <Suspense fallback={<main aria-busy="true" />}><ManualRetrospectiveClient /></Suspense>;
}
