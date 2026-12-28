/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const localeState = vi.hoisted(() => ({ current: "en" as "en" | "uk" }));
const routerState = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={String(href)} {...props}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => routerState,
}));
vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: localeState.current, setLocale: vi.fn() }),
}));
vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav /> }));

import { ProfileClient } from "@/app/settings/profile/profile-client";

const legacyProfile = {
  id: 1,
  locale: "en" as const,
  sex: "female" as const,
  dateOfBirth: "1990-01-01",
  heightCm: 180,
  targetWeightKg: 51,
  targetDate: "2030-01-01",
  autoAdvanceExercises: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localeState.current = "en";
});

describe("ProfileClient goal ownership", () => {
  it.each([
    ["en", "Your profile.", "Target weight", "Target date"],
    ["uk", "Ваш профіль.", "Цільова вага", "Цільова дата"],
  ] as const)("shows profile-only fields and copy in %s", async (locale, heading, oldWeightLabel, oldDateLabel) => {
    localeState.current = locale;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/v1/profile") return Response.json({ profile: legacyProfile });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error(`unexpected ${url}`);
    }));

    render(<ProfileClient />);
    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    const profileSection = screen.getByRole("heading", { name: locale === "en" ? "Profile" : "Профіль" }).closest("section");
    expect(profileSection).not.toBeNull();
    const profile = within(profileSection!);
    expect(profile.getByLabelText(/Height|Зріст/)).toBeTruthy();
    expect(profile.queryByText(oldWeightLabel)).toBeNull();
    expect(profile.queryByText(oldDateLabel)).toBeNull();
    expect(profile.queryByLabelText(oldWeightLabel)).toBeNull();
    expect(profile.queryByLabelText(oldDateLabel)).toBeNull();
  });

  it("submits other profile inputs without legacy goal values", async () => {
    let updatePayload: Record<string, unknown> | null = null;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/profile" && init?.method === "PUT") {
        updatePayload = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ profile: legacyProfile });
      }
      if (url === "/api/v1/profile") return Response.json({ profile: legacyProfile });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error(`unexpected ${url}`);
    }));

    const user = userEvent.setup();
    render(<ProfileClient />);
    const height = await screen.findByLabelText(/Height/);
    await user.clear(height);
    await user.type(height, "181.5");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updatePayload).toMatchObject({
      locale: "en",
      sex: "female",
      dateOfBirth: "1990-01-01",
      heightCm: "181.5",
      autoAdvanceExercises: false,
    });
    expect(updatePayload).not.toHaveProperty("targetWeightKg");
    expect(updatePayload).not.toHaveProperty("targetDate");
    expect(await screen.findByRole("status")).toBeTruthy();
  });

  it("shows account security actions and sends JSON on sign out", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/auth/sign-out") return new Response(null, { status: 200 });
      if (url === "/api/v1/profile") return Response.json({ profile: legacyProfile });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error("unexpected request");
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<ProfileClient accountEmail="account@example.invalid" />);
    await user.click(screen.getByRole("button", { name: "Account" }));
    expect(await screen.findByRole("heading", { name: "Account and security" })).toBeTruthy();
    expect(screen.getByText("account@example.invalid")).toBeTruthy();
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Change password/ }).getAttribute("href")).toBe("/settings/security");

    await user.click(screen.getByRole("button", { name: /End this session/ }));

    expect(fetchMock).toHaveBeenCalledWith("/api/auth/sign-out", expect.objectContaining({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
    }));
    expect(routerState.replace).toHaveBeenCalledWith("/login");
    expect(routerState.refresh).toHaveBeenCalledOnce();
  });

  it("signs out on every device only after a yes", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/auth/revoke-sessions") return Response.json({ status: true });
      if (url === "/api/v1/profile") return Response.json({ profile: legacyProfile });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error("unexpected request");
    });
    vi.stubGlobal("fetch", fetchMock);
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);

    const user = userEvent.setup();
    render(<ProfileClient accountEmail="account@example.invalid" />);
    await user.click(screen.getByRole("button", { name: "Account" }));
    const everywhere = await screen.findByRole("button", { name: /Sign out on every device/ });

    await user.click(everywhere);
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain("/api/auth/revoke-sessions");

    await user.click(everywhere);
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/revoke-sessions", expect.objectContaining({ method: "POST" }));
    expect(routerState.replace).toHaveBeenCalledWith("/login");
  });

  it("shows inert HealthSync preferences and saves one profile-scoped toggle", async () => {
    const preferences = {
      healthSyncEnabled: true, weightTracking: true, stepsTracking: true, nutritionTracking: true, trainingTracking: true,
      watchForStrengthTraining: true, stepperSync: true, heartRate: true, restingHeartRate: true,
      sleepDuration: true, sleepPhases: true, walkingDistance: true, walkingSpeedSync: true,
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/profile" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body)) as { healthSyncPreferences: Partial<typeof preferences> };
        return Response.json({ profile: { ...legacyProfile, healthSyncPreferences: { ...preferences, ...patch.healthSyncPreferences } } });
      }
      if (url === "/api/v1/profile") return Response.json({ profile: { ...legacyProfile, healthSyncPreferences: preferences } });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<ProfileClient />);
    await user.click(screen.getByRole("button", { name: "Sync" }));
    expect(await screen.findByText(/phone provides steps/i)).toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(15);
    expect(screen.getByRole("switch", { name: "Walking speed" })).toBeTruthy();
    const heartRate = screen.getByRole("switch", { name: "Resting heart rate" });
    expect((heartRate as HTMLInputElement).checked).toBe(true);
    await user.click(heartRate);

    expect(await screen.findByText("Preference saved.")).toBeTruthy();
    expect((heartRate as HTMLInputElement).checked).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/profile", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ healthSyncPreferences: { restingHeartRate: false } }),
    }));
  });

  it("locks the sleep phases switch while sleep duration is off", async () => {
    const preferences = {
      healthSyncEnabled: true, weightTracking: true, stepsTracking: true, nutritionTracking: true, trainingTracking: true,
      watchForStrengthTraining: true, stepperSync: true, heartRate: true, restingHeartRate: true,
      sleepDuration: true, sleepPhases: true, walkingDistance: true, walkingSpeedSync: true,
    };
    let current = { ...preferences };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/profile" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body)) as { healthSyncPreferences: Partial<typeof preferences> };
        current = { ...current, ...patch.healthSyncPreferences };
        if (!current.sleepDuration) current.sleepPhases = false;
        return Response.json({ profile: { ...legacyProfile, healthSyncPreferences: current } });
      }
      if (url === "/api/v1/profile") return Response.json({ profile: { ...legacyProfile, healthSyncPreferences: current } });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error(`unexpected ${url}`);
    }));
    const user = userEvent.setup();
    render(<ProfileClient />);
    await user.click(screen.getByRole("button", { name: "Sync" }));
    const duration = await screen.findByRole("switch", { name: "Sleep duration" });
    const phases = screen.getByRole("switch", { name: "Sleep phases" }) as HTMLInputElement;
    expect(phases.disabled).toBe(false);
    await user.click(duration);
    await screen.findByText("Preference saved.");
    expect(phases.checked).toBe(false);
    expect(phases.disabled).toBe(true);
  });

  it("locks the resting heart rate switch while heart rate is off", async () => {
    const preferences = {
      healthSyncEnabled: true, weightTracking: true, stepsTracking: true, nutritionTracking: true, trainingTracking: true,
      watchForStrengthTraining: true, stepperSync: true, heartRate: true, restingHeartRate: true,
      sleepDuration: true, sleepPhases: true, walkingDistance: true, walkingSpeedSync: true,
    };
    let current = { ...preferences };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/profile" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body)) as { healthSyncPreferences: Partial<typeof preferences> };
        current = { ...current, ...patch.healthSyncPreferences };
        if (!current.heartRate) current.restingHeartRate = false;
        return Response.json({ profile: { ...legacyProfile, healthSyncPreferences: current } });
      }
      if (url === "/api/v1/profile") return Response.json({ profile: { ...legacyProfile, healthSyncPreferences: current } });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      throw new Error(`unexpected ${url}`);
    }));
    const user = userEvent.setup();
    render(<ProfileClient />);
    await user.click(screen.getByRole("button", { name: "Sync" }));
    const heartRate = await screen.findByRole("switch", { name: "Heart rate" });
    const resting = screen.getByRole("switch", { name: "Resting heart rate" }) as HTMLInputElement;
    expect(resting.disabled).toBe(false);
    await user.click(heartRate);
    await screen.findByText("Preference saved.");
    expect(resting.checked).toBe(false);
    expect(resting.disabled).toBe(true);
    await user.click(heartRate);
    await screen.findByText("Preference saved.");
    expect(resting.disabled).toBe(false);
  });

  it("keeps nutrition goals on the nutrition tab and blocks percentages that do not total 100", async () => {
    const empty = { mode: null, calorieGoalKcal: null, proteinPercent: null, fatPercent: null, carbsPercent: null, proteinG: null, fatG: null, carbsG: null };
    const saves: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/profile") return Response.json({ profile: legacyProfile });
      if (url === "/api/v1/profile/stepper-equipment") return Response.json({ assignments: [] });
      if (url === "/api/v1/profile/body-composition-reference-measurements") return Response.json({ measurements: [] });
      if (url === "/api/v1/profile/nutrition-goals" && init?.method === "PUT") {
        saves.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({ goals: { ...empty, mode: "percent", calorieGoalKcal: 2000, proteinPercent: 30, fatPercent: 30, carbsPercent: 40 }, targets: { calorieKcal: 2000, proteinG: 150, fatG: 66.7, carbsG: 200 } });
      }
      if (url === "/api/v1/profile/nutrition-goals") return Response.json({ goals: empty, targets: { calorieKcal: null, proteinG: null, fatG: null, carbsG: null } });
      if (url === "/api/v1/profile/calorie-source") return Response.json({});
      throw new Error(`unexpected ${url}`);
    }));

    const user = userEvent.setup();
    render(<ProfileClient />);
    await user.click(screen.getByRole("button", { name: "Nutrition" }));
    expect(await screen.findByRole("heading", { name: "Nutrition goals" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Profile" })).toBeNull();

    await user.click(screen.getByRole("radio", { name: "Calories and percentages" }));
    await user.type(screen.getByLabelText(/Calorie goal/), "2000");
    await user.type(screen.getByLabelText("Protein"), "30");
    await user.type(screen.getByLabelText("Fat"), "30");
    await user.type(screen.getByLabelText("Carbs"), "35");
    expect(screen.getByText(/Total: 95%/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save goals" }));
    expect(await screen.findByText(/add up to 100%/)).toBeTruthy();
    expect(saves).toHaveLength(0);

    await user.clear(screen.getByLabelText("Carbs"));
    await user.type(screen.getByLabelText("Carbs"), "40");
    await user.click(screen.getByRole("button", { name: "Save goals" }));
    expect(await screen.findByText("Goals saved.")).toBeTruthy();
    expect(saves).toEqual([{ mode: "percent", calorieGoalKcal: 2000, proteinPercent: 30, fatPercent: 30, carbsPercent: 40 }]);
  });
});
