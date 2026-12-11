/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "en", setLocale: vi.fn() }) }));
vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav /> }));
import { ProfileClient } from "@/app/settings/profile/profile-client";

const profile = { id: 1, locale: "en", sex: "male", dateOfBirth: "1990-01-01", heightCm: 180, targetWeightKg: null, targetDate: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };

describe("ProfileClient stepper equipment", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  it("does not expose configurable stepper equipment in the profile", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/v1/profile/api-keys")
        ? Response.json({ keys: [] })
        : String(input).includes("/api/v1/profile/body-composition-reference-measurements")
          ? Response.json({ measurements: [], total: 0 })
        : Response.json({ profile }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileClient />);
    expect(await screen.findByRole("heading", { name: "Your profile." })).toBeTruthy();
    expect(screen.queryByText(/MS100/i)).toBeNull();
    // The profile tab loads only the profile; each other tab loads its own data when opened.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("heading", { name: "Body-composition measurements" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "InBody" }));
    expect(await screen.findByRole("heading", { name: "Body-composition measurements" })).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/body-composition-reference-measurements?page=1&pageSize=4"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/v1/profile/api-keys"))).toBe(true));
  });
});
