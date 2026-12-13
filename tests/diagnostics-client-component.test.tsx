import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={String(href)} {...props}>{children}</a> }));

import { DiagnosticsClient } from "@/app/diagnostics/diagnostics-client";

describe("DiagnosticsClient", () => {
  it("renders an honest multi-dimensional loading surface and navigation", () => {
    const html = renderToStaticMarkup(<DiagnosticsClient />);
    expect(html).toContain("What the model knows—and what it does not.");
    expect(html).not.toContain("There is no single overall score");
    expect(html).toContain("Loading model status");
    expect(html).toContain("href=\"/diagnostics\"");
  });

  it("keeps recalculate wording available for the empty modeled-history state", async () => {
    const { recalculateModelPresentation } = await import("@/modules/model-forecast/forecast-ui");
    expect(recalculateModelPresentation("uk").action).toBe("Перерахувати модель");
    expect(recalculateModelPresentation("en").hint).toMatch(/health-table/);
  });
});

