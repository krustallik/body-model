/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CalendarNoteListQuerySchema,
  UpsertCalendarNoteSchema,
} from "@/modules/training/training-calendar-note.schema";
import { TrainingCalendarNoteService } from "@/modules/training/training-calendar-note.service";
import { TrainingCalendarNoteRepository } from "@/modules/training/training-calendar-note.repository";
import type { PrismaClient } from "@prisma/client";
import { TrainingCalendarPanel } from "@/app/training/training-calendar-panel";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA" }),
}));

describe("Training calendar notes schema and service", () => {
  it("validates query range and trims note text up to 500 chars", () => {
    expect(CalendarNoteListQuerySchema.safeParse({ from: "2026-12-01", to: "2026-12-31" }).success).toBe(true);
    expect(CalendarNoteListQuerySchema.safeParse({ from: "2026-12-31", to: "2026-12-01" }).success).toBe(false);

    const parsed = UpsertCalendarNoteSchema.parse({ date: "2026-12-22", note: "  Захворів, температура 38  " });
    expect(parsed.note).toBe("Захворів, температура 38");

    expect(UpsertCalendarNoteSchema.safeParse({ date: "2026-12-22", note: "a".repeat(501) }).success).toBe(false);
  });

  it("upserts non-empty notes and deletes when saved blank", async () => {
    const repo = {
      list: vi.fn(async () => []),
      upsert: vi.fn(async (_profileId: number, date: string, note: string) => ({
        id: 1,
        date,
        note,
        createdAt: "2026-12-22T10:00:00.000Z",
        updatedAt: "2026-12-22T10:00:00.000Z",
      })),
      deleteByDate: vi.fn(async () => true),
    } as unknown as TrainingCalendarNoteRepository;

    const service = new TrainingCalendarNoteService(repo);
    const saved = await service.saveNote(1, { date: "2026-12-22", note: "Захворів" });
    expect(saved?.note).toBe("Захворів");
    expect(repo.upsert).toHaveBeenCalledWith(1, "2026-12-22", "Захворів");

    const cleared = await service.saveNote(1, { date: "2026-12-22", note: "" });
    expect(cleared).toBeNull();
    expect(repo.deleteByDate).toHaveBeenCalledWith(1, "2026-12-22");

    expect(await service.listNotes(1, { from: "2026-12-01", to: "2026-12-31" })).toEqual([]);
    expect(repo.list).toHaveBeenCalledWith(1, { from: "2026-12-01", to: "2026-12-31" });
    expect(await service.deleteNote(1, "2026-12-22")).toBe(true);
  });

  it("maps Prisma repository reads, upserts, and deletes cleanly", async () => {
    const createdAt = new Date("2026-12-22T10:00:00.000Z");
    const updatedAt = new Date("2026-12-22T11:00:00.000Z");
    const findMany = vi.fn(async () => [{ id: 7, date: "2026-12-22", note: "Захворів", createdAt, updatedAt }]);
    const upsert = vi.fn(async () => ({ id: 7, date: "2026-12-22", note: "Одужую", createdAt, updatedAt }));
    const deleteMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const mockPrisma = {
      trainingCalendarNote: { findMany, upsert, deleteMany },
    } as unknown as PrismaClient;

    const repository = new TrainingCalendarNoteRepository(mockPrisma);

    const all = await repository.list(5);
    expect(all).toEqual([{
      id: 7,
      date: "2026-12-22",
      note: "Захворів",
      createdAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-22T11:00:00.000Z",
    }]);
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { profileId: 5 },
    }));

    await repository.list(5, { from: "2026-12-01", to: "2026-12-31" });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { profileId: 5, date: { gte: "2026-12-01", lte: "2026-12-31" } },
    }));

    const saved = await repository.upsert(5, "2026-12-22", "Одужую");
    expect(saved.note).toBe("Одужую");
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId_date: { profileId: 5, date: "2026-12-22" } },
      create: { profileId: 5, date: "2026-12-22", note: "Одужую" },
      update: { note: "Одужую" },
    }));

    expect(await repository.deleteByDate(5, "2026-12-22")).toBe(true);
    expect(await repository.deleteByDate(5, "2026-12-22")).toBe(false);
  });
});

describe("TrainingCalendarPanel notes and work indicators", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/training");
  });

  it("renders work hours and day notes on calendar cells and saves/deletes notes in the modal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-23T10:00:00.000Z"));
    try {
      const savedNotes = [
        {
          id: 10,
          date: "2026-12-22",
          note: "Захворів",
          createdAt: "2026-12-22T12:00:00.000Z",
          updatedAt: "2026-12-22T12:00:00.000Z",
        },
      ];
      const putBodies: Array<{ date: string; note: string }> = [];
      const deletedDates: string[] = [];

      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.includes("/api/v1/training/sessions/recent")) {
          return Response.json({ sessions: [], totalCount: 0 });
        }
        if (url.includes("/api/v1/training/stepper-workouts")) {
          return Response.json({ workouts: [], totalCount: 0 });
        }
        if (url.includes("/api/v1/work-intervals")) {
          return Response.json({
            intervals: [
              {
                id: 5,
                date: "2026-12-20",
                startTime: "08:00",
                endTime: "16:00",
                startAt: "2026-12-20T07:00:00.000Z",
                endAt: "2026-12-20T15:00:00.000Z",
                timezone: "Europe/Bratislava",
                category: "manualLight",
                breakMinutes: 30,
                breakSource: "user-entered",
                createdAt: "2026-12-20T15:00:00.000Z",
                updatedAt: "2026-12-20T15:00:00.000Z",
              },
            ],
          });
        }
        if (url.includes("/api/v1/training/calendar-notes")) {
          if (method === "GET") return Response.json({ notes: savedNotes });
          if (method === "PUT") {
            const payload = JSON.parse(String(init?.body ?? "{}")) as { date: string; note: string };
            putBodies.push(payload);
            return Response.json({
              note: {
                id: 11,
                date: payload.date,
                note: payload.note,
                createdAt: "2026-12-23T10:00:00.000Z",
                updatedAt: "2026-12-23T10:00:00.000Z",
              },
            });
          }
          if (method === "DELETE") {
            const parsedUrl = new URL(url, "http://localhost");
            const date = parsedUrl.searchParams.get("date") ?? "";
            deletedDates.push(date);
            return Response.json({ deleted: true });
          }
        }
        return new Response(null, { status: 404 });
      }));
      vi.spyOn(window, "confirm").mockReturnValue(true);

      const user = userEvent.setup();
      render(
        <TrainingCalendarPanel
          uk
          intlLocale="uk-UA"
          refreshVersion={0}
          showMatchStatus={false}
          stepperEnabled
          workEnabled
          stepperAddDisabled={false}
          stepperBusy={false}
          busySessionId={null}
          reconBusyId={null}
          onAddStepper={vi.fn()}
          onDeleteSession={vi.fn()}
          onEditStepper={vi.fn()}
          onDeleteStepper={vi.fn()}
          onConfirmReconciliation={vi.fn()}
          onRejectReconciliation={vi.fn()}
        />,
      );

      await waitFor(() => {
        const workCell = document.querySelector('[data-date="2026-12-20"]');
        expect(workCell?.getAttribute("data-has-work")).toBe("true");
        expect(workCell?.textContent).toContain("7,5 год");
      });

      const sickCell = document.querySelector('[data-date="2026-12-22"]') as HTMLButtonElement;
      expect(sickCell.getAttribute("data-has-note")).toBe("true");
      expect(sickCell.textContent).toContain("Захворів");

      // Open Dec 23 and add a new comment
      const todayCell = document.querySelector('[data-date="2026-12-23"]') as HTMLButtonElement;
      await user.click(todayCell);
      const textarea = await screen.findByRole("textbox", { name: "Коментар до дня" });
      await user.type(textarea, "Все ще хворію, день відпочинку");
      await user.click(screen.getByRole("button", { name: "Зберегти коментар" }));

      await waitFor(() => expect(putBodies).toEqual([{ date: "2026-12-23", note: "Все ще хворію, день відпочинку" }]));
      expect(document.querySelector('[data-date="2026-12-23"]')?.getAttribute("data-has-note")).toBe("true");

      // Delete the saved comment on Dec 23
      await user.click(screen.getByRole("button", { name: "Видалити" }));
      await waitFor(() => expect(deletedDates).toEqual(["2026-12-23"]));
      expect(document.querySelector('[data-date="2026-12-23"]')?.getAttribute("data-has-note")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
