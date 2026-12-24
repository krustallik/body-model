/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "en", intlLocale: "en-US", setLocale: () => undefined }),
}));
vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav>nav</nav> }));
vi.mock("@/app/training/exercise-load-config-editor", () => ({ ExerciseLoadConfigEditor: () => null }));

import { ProgramEditorClient } from "@/app/training/program-editor";

const catalogExercise = {
  id: 5,
  name: "Push up",
  stableKey: "pushup",
  isActive: true,
  archivedAt: null,
  muscleMapping: null,
  loadAccountingConfig: null,
};

function programExercise(plannedSets: number) {
  return {
    catalogId: catalogExercise.id,
    catalogName: catalogExercise.name,
    plannedSets,
    plannedRepsMin: null,
    plannedRepsMax: null,
    plannedRir: null,
    order: 0,
  };
}

function editorFetch(programId: number, patchResponse: () => Response = () => Response.json({ program: { id: programId } })) {
  return vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/v1/training/exercises") return Response.json({ exercises: [catalogExercise] });
    if (url === `/api/v1/training/programs/${programId}` && !init?.method) {
      return Response.json({ program: { name: "Push day", exercises: [programExercise(2)] } });
    }
    if (url === `/api/v1/training/programs/${programId}` && init?.method === "PATCH") return patchResponse();
    return new Response("not found", { status: 404 });
  });
}

describe("Training program editor planned sets", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    navigation.push.mockReset();
    navigation.refresh.mockReset();
    window.history.replaceState(null, "", "/");
  });

  it("lets an edited set count be cleared and replaced before saving", async () => {
    const user = userEvent.setup();
    const fetchMock = editorFetch(7);
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramEditorClient programId={7} />);
    const sets = await screen.findByLabelText("Planned sets");
    await user.clear(sets);
    expect((sets as HTMLInputElement).value).toBe("");
    await user.type(sets, "3");
    expect((sets as HTMLInputElement).value).toBe("3");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(navigation.push).toHaveBeenCalledOnce());
    const patchCall = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/v1/training/programs/7" && init?.method === "PATCH");
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({ exercises: [{ plannedSets: 3 }] });
  });

  it.each([
    { value: "", label: "blank" },
    { value: "0", label: "zero" },
    { value: "2.5", label: "fractional" },
  ])("rejects a $label planned set count on save", async ({ value }) => {
    const user = userEvent.setup();
    const fetchMock = editorFetch(7);
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramEditorClient programId={7} />);
    const sets = await screen.findByLabelText("Planned sets");
    await user.clear(sets);
    if (value) await user.type(sets, value);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Planned sets must be a whole number from 1 to 50.");
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/training/programs/7", expect.objectContaining({ method: "PATCH" }));
  });

  it.each([
    { field: "Reps from", value: "0", label: "reps below the minimum" },
    { field: "Target RIR", value: "11", label: "RIR above the maximum" },
    { field: "Planned sets", value: "51", label: "sets above the maximum" },
  ])("blocks save for $label", async ({ field, value }) => {
    const user = userEvent.setup();
    const fetchMock = editorFetch(7);
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramEditorClient programId={7} />);
    const input = await screen.findByLabelText(field);
    await user.clear(input);
    await user.type(input, value);
    await user.click(screen.getByRole("button", { name: "Save" }));

    if (field === "Planned sets") {
      expect((await screen.findByRole("alert")).textContent).toContain("Planned sets must be a whole number from 1 to 50.");
    } else {
      expect((input.closest("form") as HTMLFormElement).checkValidity()).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/training/programs/7", expect.objectContaining({ method: "PATCH" }));
  });

  it("accepts the upper planned set count of 50", async () => {
    const user = userEvent.setup();
    const fetchMock = editorFetch(7);
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramEditorClient programId={7} />);
    const sets = await screen.findByLabelText("Planned sets");
    await user.clear(sets);
    await user.type(sets, "50");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(navigation.push).toHaveBeenCalledOnce());
    const patchCall = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/v1/training/programs/7" && init?.method === "PATCH");
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({ exercises: [{ plannedSets: 50 }] });
  });

  it("lets a new exercise set count be cleared, typed, and saved", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/training/exercises") return Response.json({ exercises: [catalogExercise] });
      if (url === "/api/v1/training/programs" && init?.method === "POST") return Response.json({ program: { id: 11 } });
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramEditorClient />);
    await user.type(await screen.findByLabelText("Name"), "Push day");
    await user.click(screen.getByRole("button", { name: "Choose exercise from catalog" }));
    const picker = await screen.findByRole("dialog", { name: "Exercise catalog" });
    await user.click(within(picker).getByRole("button", { name: /^All exercises/ }));
    await user.click(await within(picker).findByRole("button", { name: /Push up/ }));
    const sets = within(picker).getByLabelText("Planned sets");
    await user.clear(sets);
    await user.type(sets, "4");
    await user.click(within(picker).getByRole("button", { name: "Add exercise" }));
    expect((await screen.findByLabelText("Planned sets") as HTMLInputElement).value).toBe("4");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(navigation.push).toHaveBeenCalledOnce());
    const postCall = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/v1/training/programs" && init?.method === "POST");
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({ exercises: [{ plannedSets: 4 }] });
  });

  it.each([
    { value: "", label: "blank" },
    { value: "0", label: "zero" },
    { value: "2.5", label: "fractional" },
  ])("rejects $label planned sets while adding an exercise to a new program", async ({ value }) => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo) => (
      String(input) === "/api/v1/training/exercises"
        ? Response.json({ exercises: [catalogExercise] })
        : new Response("not found", { status: 404 })
    ));
    vi.stubGlobal("fetch", fetchMock);

    render(<ProgramEditorClient />);
    await user.click(await screen.findByRole("button", { name: "Choose exercise from catalog" }));
    const picker = await screen.findByRole("dialog", { name: "Exercise catalog" });
    await user.click(within(picker).getByRole("button", { name: /^All exercises/ }));
    await user.click(await within(picker).findByRole("button", { name: /Push up/ }));
    const sets = within(picker).getByLabelText("Planned sets");
    await user.clear(sets);
    if (value) await user.type(sets, value);
    await user.click(within(picker).getByRole("button", { name: "Add exercise" }));

    expect(within(picker).getByRole("alert").textContent).toContain("Planned sets must be a whole number from 1 to 50.");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(within(screen.getByRole("main")).queryByText("Push up", { selector: "strong" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/training/programs", expect.objectContaining({ method: "POST" }));
  });

  it("says what is wrong with the set count inside the exercise picker", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", editorFetch(7));
    render(<ProgramEditorClient programId={7} />);
    await user.click(await screen.findByRole("button", { name: "Choose exercise from catalog" }));
    const dialog = await screen.findByRole("dialog");
    const sets = within(dialog).getByLabelText(/Planned sets/);
    await user.clear(sets);
    await user.type(sets, "99");
    expect(within(dialog).getByRole("alert").textContent).toBe("Planned sets must be a whole number from 1 to 50.");
    await user.clear(sets);
    await user.type(sets, "5");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("asks before it saves over a version made in another window", async () => {
    const user = userEvent.setup();
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      if (String(input) === "/api/v1/training/exercises") return Response.json({ exercises: [catalogExercise] });
      if (!init?.method) return Response.json({ program: { name: "Push day", currentVersionId: 11, exercises: [programExercise(2)] } });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push(body);
      return body.baseVersionId === 12
        ? Response.json({ program: { id: 7 } })
        : Response.json({ error: "program_changed", currentVersionId: 12 }, { status: 409 });
    }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ProgramEditorClient programId={7} />);
    await screen.findByLabelText("Planned sets");

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed in another window");
    expect(sent.map(({ baseVersionId }) => baseVersionId)).toEqual([11]);
    expect(navigation.push).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(navigation.push).toHaveBeenCalledOnce());
    expect(sent.map(({ baseVersionId }) => baseVersionId)).toEqual([11, 11, 12]);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
