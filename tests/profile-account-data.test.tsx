/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "uk" }) }));

import { ProfileAccountData } from "@/app/settings/profile/profile-account-data";
import { privacyNotice } from "@/modules/account/privacy-notice";
import { REGISTRATION_CONSENT_VERSION } from "@/modules/auth/registration-consent";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const consent = (acceptedAt: string | null) => Response.json({ consent: { currentVersion: REGISTRATION_CONSENT_VERSION, acceptedAt } });
const assign = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", { ...window.location, assign });
  assign.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("My data in the profile", () => {
  it("offers the download and records a missing consent", async () => {
    fetchMock.mockResolvedValueOnce(consent(null)).mockResolvedValueOnce(consent("2026-02-03T10:00:00.000Z"));
    render(<ProfileAccountData locale="uk" contactEmail="help@example.test" />);
    expect(screen.getByRole("link", { name: "Завантажити мої дані" }).getAttribute("href")).toBe("/api/v1/account/export");
    await userEvent.click(await screen.findByRole("button", { name: "Погоджуюся" }));
    expect(await screen.findByText(/Згоду надано: 3 лютого 2026/)).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toEqual({ consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION });
    expect(screen.queryByRole("button", { name: "Погоджуюся" })).toBeNull();
  });

  it("deletes the account only after the question is answered", async () => {
    fetchMock.mockResolvedValueOnce(consent("2026-02-03T10:00:00.000Z"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    render(<ProfileAccountData locale="uk" contactEmail={null} />);
    await userEvent.type(screen.getByLabelText("Ваш пароль"), "my-password");
    const button = screen.getByRole("button", { name: "Видалити назавжди" });
    await userEvent.click(button);
    expect(confirm).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(Response.json({ error: "invalid_password" }, { status: 400 }));
    await userEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain("Пароль не підходить");
    expect(assign).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json({ deleted: true }));
    await userEvent.click(button);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/login"));
    expect(fetchMock.mock.lastCall![1]).toMatchObject({ method: "DELETE", body: JSON.stringify({ password: "my-password" }) });
  });
});

describe("privacy notice", () => {
  it("has the same sections in both languages and shows the contact when there is one", () => {
    expect(privacyNotice("uk", null).sections).toHaveLength(privacyNotice("en", null).sections.length);
    expect(privacyNotice("uk", "help@example.test").sections.at(-1)!.text).toContain("help@example.test");
    expect(privacyNotice("en", null).sections.at(-1)!.text).toContain("administrator");
  });
});
