/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "en", intlLocale: "en-US", setLocale: () => undefined }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav>nav</nav>,
}));

vi.mock("@/app/training/set-create-operation-store", () => ({
  listStepperCreateOperations: async () => [],
  markStepperCreateOperationTombstoned: async () => null,
  markStepperCreateOperationRejected: async () => null,
  replaceStepperCreateOperation: async () => undefined,
  storeStepperCreateOperation: async () => undefined,
  removeStepperCreateOperation: async () => undefined,
}));

import { TrainingClient } from "@/app/training/training-client";
import { MATCH_STATUS, SESSION_STATUS } from "@/modules/training/training.constants";
import styles from "@/app/training/training.module.css";

describe("Training hub UI", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("uses wider training hub layout shell", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    const { container } = render(<TrainingClient />);
    await waitFor(() => expect(screen.getByText("Training")).toBeTruthy());
    expect(container.querySelector(`.${styles.trainingHubPage}`)).toBeTruthy();
    expect(container.querySelectorAll(`.${styles.trainingHubGrid}`).length).toBeGreaterThan(0);
  });

  it("does not show model publication status for a stale completed-workout return URL", async () => {
    window.history.replaceState(null, "", "/training?programsRefresh=123&finishPublication=stale");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    render(<TrainingClient />);

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/model publication|energy|glycogen|unified recalculation/i)).toBeNull();
  });

  it("starts a free workout without asking for manual session or cycle context", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/start-dynamic") && init?.method === "POST") {
        return Response.json({ session: { id: 91 } }, { status: 201 });
      }
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TrainingClient />);
    await user.click(await screen.findByRole("button", { name: /Start workout/i }));
    await user.click(await screen.findByRole("button", { name: /Strength training/i }));
    const start = await screen.findByRole("button", { name: "Start without a program" });
    await user.click(start);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/training/sessions/start-dynamic",
      expect.objectContaining({ method: "POST" }),
    ));
    const startRequest = fetchMock.mock.calls.find(([input, init]) => String(input) === "/api/v1/training/sessions/start-dynamic" && init?.method === "POST");
    const body = JSON.parse(String(startRequest?.[1]?.body)) as Record<string, unknown>;
    expect(body).toHaveProperty("timeZone", expect.any(String));
    expect(body).not.toHaveProperty("sessionIntent");
    expect(body).not.toHaveProperty("trainingBlockLabel");
    expect(body).not.toHaveProperty("trainingWeekNumber");
    expect(screen.queryByText("Session plan context")).toBeNull();
    expect(screen.queryByLabelText("Session intent")).toBeNull();
  });

  it("styles Archive as a destructive control and confirms before archive", async () => {
    const user = userEvent.setup();
    let archived = false;
    let programReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs") && !url.includes("/archive") && !init?.method) {
        programReads += 1;
        if (archived) return Response.json({ programs: [] });
        return Response.json({
          programs: [{
            id: 7,
            name: "Push A",
            archivedAt: null,
            currentVersionId: 11,
            currentVersionNumber: 1,
            exerciseCount: 3,
            createdAt: "2026-09-01T10:00:00.000Z",
            updatedAt: "2026-09-01T10:00:00.000Z",
          }],
        });
      }
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      if (url.includes("/archive") && init?.method === "POST") {
        archived = true;
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<TrainingClient />);
    await user.click(await screen.findByRole("button", { name: /Start workout/i }));
    await user.click(await screen.findByRole("button", { name: /Strength training/i }));
    await waitFor(() => expect(screen.getByText("Push A")).toBeTruthy());

    expect(screen.getByText("3 exercises")).toBeTruthy();
    expect(screen.queryByText(/3 exercises · v\d+/)).toBeNull();

    const archive = screen.getByRole("button", { name: "Archive" });
    expect(archive.className).toContain(styles.archiveButton);
    await user.click(archive);

    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/training/programs/7/archive",
        expect.objectContaining({ method: "POST" }),
      );
    });
    await waitFor(() => expect(screen.queryByText("Push A")).toBeNull());
    expect(programReads).toBe(1);
  });

  it("deletes a completed diary session after explaining cascaded diary data and refreshes immediately", async () => {
    const user = userEvent.setup();
    let deleted = false;
    let recentReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs") && !init?.method) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) {
        recentReads += 1;
        return Response.json({ sessions: deleted ? [] : [{
          id: 12,
          status: SESSION_STATUS.COMPLETED,
          entryMode: "LIVE",
          programId: null,
          programName: null,
          webStartedAt: "2026-09-17T15:54:00.000Z",
          webEndedAt: "2026-09-17T15:58:00.000Z",
          occurrenceAt: "2026-09-17T15:54:00.000Z",
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: null,
          matchedWorkoutId: 987,
          planCompletionPercent: null,
        }] });
      }
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      if (url.endsWith("/api/v1/training/sessions/12") && init?.method === "DELETE") {
        deleted = true;
        return Response.json({ deleted: true, matchedWorkoutId: 987, modelPublicationStatus: "stale" });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<TrainingClient />);
    const dayButton = await screen.findByRole("button", { name: /Sep 17, 2026: Free workout/i });
    await user.click(dayButton);
    await screen.findByRole("link", { name: "Free workout" });
    await user.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.queryByRole("link", { name: "Free workout" })).toBeNull());
    expect(await screen.findByText("No workouts recorded on this day")).toBeTruthy();
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("sets, and accounting snapshots"));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("Garmin and Apple Health"));
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/training/sessions/12", { method: "DELETE" });
    expect((await screen.findByRole("status")).textContent).toContain("Session deleted.");
    expect(screen.queryByText(/model publication|energy|glycogen|unified recalculation/i)).toBeNull();
    expect(recentReads).toBeGreaterThanOrEqual(2);
  });

  it("shows only the calendar on the main screen, omits Body map from header, and reveals session details in the day modal", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) {
        return Response.json({
          sessions: [{
            id: 1,
            status: SESSION_STATUS.COMPLETED,
            entryMode: "LIVE",
            programId: 7,
            programName: "Push A",
            webStartedAt: "2026-09-17T15:54:00.000Z",
            webEndedAt: "2026-09-17T15:58:00.000Z",
            occurrenceAt: "2026-09-17T15:54:00.000Z",
            matchStatus: MATCH_STATUS.UNMATCHED,
            matchMethod: null,
            matchedWorkoutId: null,
            planCompletionPercent: 100,
          }],
        });
      }
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    const { container } = render(<TrainingClient />);
    const dayButton = await screen.findByRole("button", { name: /Sep 17, 2026: Push A/i });
    const sections = Array.from(container.querySelectorAll("section"));
    expect(sections.map((node) => node.getAttribute("aria-label"))).toEqual(["Workout calendar"]);
    expect(screen.queryByRole("link", { name: "Body map" })).toBeNull();
    expect(screen.getByRole("button", { name: /Start workout/i })).toBeTruthy();
    expect(screen.queryByText(/No sessions need attention/i)).toBeNull();
    expect(screen.queryByRole("region", { name: "Active session" })).toBeNull();

    await user.click(dayButton);
    await waitFor(() => {
      expect(screen.getByText(/Unmatched/i)).toBeTruthy();
      expect(screen.getByText("100% of plan")).toBeTruthy();
    });
    expect(screen.getByText("100% of plan").className).toContain(styles.planCompletionComplete);
  });

  it("surfaces match-attention before the workout calendar when items exist", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) {
        return Response.json({
          sessions: [{
            id: 9,
            status: SESSION_STATUS.COMPLETED,
            entryMode: "LIVE",
            programId: 7,
            programName: "Push A",
            webStartedAt: "2026-09-16T12:00:00.000Z",
            webEndedAt: "2026-09-16T13:00:00.000Z",
            occurrenceAt: "2026-09-16T12:00:00.000Z",
            matchStatus: MATCH_STATUS.AMBIGUOUS,
            matchMethod: null,
            matchedWorkoutId: null,
          }],
        });
      }
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    const { container } = render(<TrainingClient />);
    await waitFor(() => {
      expect(screen.getByText("Ambiguous")).toBeTruthy();
    });
    const sections = Array.from(container.querySelectorAll("section"));
    const attentionIndex = sections.findIndex((node) => node.getAttribute("aria-label") === "Match attention");
    const calendarIndex = sections.findIndex((node) => node.getAttribute("aria-label") === "Workout calendar");
    expect(sections.some((node) => node.getAttribute("aria-label") === "Training plan context")).toBe(false);
    expect(attentionIndex).toBeGreaterThanOrEqual(0);
    expect(calendarIndex).toBeGreaterThan(attentionIndex);
  });

  it("lets the user stop waiting for Garmin from Training attention", async () => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    } });
    const requests: Array<{ url: string; method: string; body: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [{
        id: 12,
        status: SESSION_STATUS.COMPLETED,
        entryMode: "LIVE",
        programId: 7,
        programName: "Full body A",
        webStartedAt: "2026-12-01T10:00:00.000Z",
        webEndedAt: "2026-12-01T11:00:00.000Z",
        occurrenceAt: "2026-12-01T10:00:00.000Z",
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedWorkoutId: null,
      }], totalCount: 1 });
      if (url.includes("/sessions/12/match")) return Response.json({ session: { matchStatus: "UNMATCHED" } });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    const user = userEvent.setup();
    render(<TrainingClient />);
    const stopButton = await screen.findByRole("button", { name: "Stop waiting for Garmin" });
    await user.click(stopButton);

    expect(await screen.findByRole("dialog", { name: "Are you sure?" })).toBeTruthy();
    expect(requests.some(({ method }) => method === "POST")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Yes, stop waiting" }));
    expect(await screen.findByRole("dialog", { name: "Done" })).toBeTruthy();
    expect(screen.getByText("Garmin wait stopped. Recorded sets are preserved.")).toBeTruthy();
    expect(screen.getByText("Full body A")).toBeTruthy();
    expect(requests.find(({ method }) => method === "POST")).toMatchObject({
      url: "/api/v1/training/sessions/12/match",
      body: JSON.stringify({ workoutId: null }),
    });
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByText("Full body A")).toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows distinct strength and stepper markers on the calendar and lists both in the day modal", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) {
        return Response.json({
          sessions: [{
            id: 21,
            status: SESSION_STATUS.COMPLETED,
            entryMode: "LIVE",
            programId: 7,
            programName: "Upper B",
            webStartedAt: "2026-09-18T10:00:00.000Z",
            webEndedAt: "2026-09-18T11:00:00.000Z",
            occurrenceAt: "2026-09-18T10:00:00.000Z",
            matchStatus: MATCH_STATUS.MATCHED,
            matchMethod: null,
            matchedWorkoutId: 500,
            planCompletionPercent: 90,
          }],
        });
      }
      if (url.includes("/stepper-workouts")) {
        return Response.json({
          workouts: [{
            id: 77,
            type: "Stair Climbing",
            startAt: "2026-09-18T17:00:00.000Z",
            endAt: "2026-09-18T17:20:00.000Z",
            durationMinutes: 20,
            activeEnergyKcal: 160,
            manualStepCount: 1500,
            source: "manual",
            syncProtected: false,
            editable: true,
          }],
        });
      }
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      return new Response("not found", { status: 404 });
    }));

    render(<TrainingClient />);
    const dayButton = await screen.findByRole("button", { name: /Sep 18, 2026: Upper B, Stepper/i });
    expect(dayButton.querySelector('[data-kind="strength"]')).toBeTruthy();
    expect(dayButton.querySelector('[data-kind="stepper"]')).toBeTruthy();

    await user.click(dayButton);
    expect(await screen.findByRole("link", { name: "Upper B" })).toBeTruthy();
    expect(screen.getByText(/1,500 steps/i)).toBeTruthy();
  });

  it("hides Stepper in Start workout and goes straight to program picker when stepperSync is disabled", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/api/v1/profile")) {
        return Response.json({ profile: { healthSyncPreferences: { stepperSync: false } } });
      }
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) {
        return Response.json({
          programs: [{
            id: 7,
            name: "Push A",
            archivedAt: null,
            currentVersionId: 11,
            currentVersionNumber: 1,
            exerciseCount: 4,
            createdAt: "2026-09-01T10:00:00.000Z",
            updatedAt: "2026-09-01T10:00:00.000Z",
          }],
        });
      }
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    render(<TrainingClient />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add stepper" })).toBeNull());

    await user.click(screen.getByRole("button", { name: /Start workout/i }));
    expect(screen.queryByRole("button", { name: /Stepper/i })).toBeNull();
    expect(await screen.findByText("Push A")).toBeTruthy();
  });

  it("renders the LIVE active session banner with Resume and hides Start without a program", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) {
        return Response.json({
          session: {
            id: 42,
            status: SESSION_STATUS.ACTIVE,
            entryMode: "LIVE",
            programId: 7,
            programName: "Push A",
            webStartedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
            webEndedAt: null,
            exercises: [],
          },
        });
      }
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    render(<TrainingClient />);
    expect(await screen.findByText("LIVE")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Resume" }).getAttribute("href")).toContain("/training/sessions/42");
    expect(screen.queryByRole("button", { name: "Start without a program" })).toBeNull();
  });

  it("keeps Stepper entry inside the Start modal and preserves URL step and typed values across reload", async () => {
    const user = userEvent.setup();
    window.sessionStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) return Response.json({ sessions: [] });
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    const firstMount = render(<TrainingClient />);
    await user.click(await screen.findByRole("button", { name: /Start workout/i }));
    expect(window.location.search).toContain("startModal=type");
    const step1Dialog = await screen.findByRole("dialog");
    const stepperBtn = within(step1Dialog).getByRole("button", { name: /^Stepper/i });
    await waitFor(() => expect((stepperBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(stepperBtn);
    expect(window.location.search).toContain("startModal=stepper");

    const dialog = await screen.findByRole("dialog");
    const durationInput = dialog.querySelector('input[aria-label="Stepper duration"]') as HTMLInputElement;
    expect(durationInput).toBeTruthy();
    await user.clear(durationInput);
    await user.type(durationInput, "35");

    // Simulate browser reload with same URL + sessionStorage.
    firstMount.unmount();
    render(<TrainingClient />);
    const restoredDialog = await screen.findByRole("dialog");
    const restoredDuration = restoredDialog.querySelector('input[aria-label="Stepper duration"]') as HTMLInputElement;
    expect(restoredDuration.value).toBe("35");
  });

  it("places date-only MANUAL_RETROSPECTIVE sessions on the calendar using trainingLocalDate", async () => {
    window.history.replaceState(null, "", "/training?day=2026-10-25");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/programs")) return Response.json({ programs: [] });
      if (url.includes("/sessions/recent")) {
        return Response.json({
          sessions: [{
            id: 99,
            status: SESSION_STATUS.COMPLETED,
            entryMode: "MANUAL_RETROSPECTIVE",
            trainingLocalDate: "2026-10-25",
            programId: null,
            programName: null,
            webStartedAt: null,
            webEndedAt: null,
            occurrenceAt: null,
            matchStatus: MATCH_STATUS.UNMATCHED,
            matchMethod: null,
            matchedWorkoutId: null,
            loggedSets: 1,
            plannedSets: 0,
            planCompletionPercent: null,
          }],
        });
      }
      if (url.includes("/match-attention")) return Response.json({ sessions: [] });
      if (url.includes("/stepper-workouts")) return Response.json({ workouts: [] });
      return new Response("not found", { status: 404 });
    }));

    render(<TrainingClient />);
    const dialog = await screen.findByRole("dialog");
    const link = await within(dialog).findByRole("link", { name: "Free workout" });
    expect(link.getAttribute("href")).toContain("/training/sessions/99?");
    expect(within(dialog).getByText(/2026-10-25 · date only/i)).toBeTruthy();
  });
});
