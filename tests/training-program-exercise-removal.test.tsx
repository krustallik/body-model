/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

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

const names = ["Alpha", "Bravo", "Charlie"];
const catalog = names.map((name, index) => ({
  id: index + 1,
  name,
  stableKey: `ex-${index + 1}`,
  isActive: true,
  archivedAt: null,
  muscleMapping: null,
  loadAccountingConfig: null,
}));

function programFetch() {
  return vi.fn(async (input: RequestInfo) => {
    const url = String(input);
    if (url === "/api/v1/training/exercises") return Response.json({ exercises: catalog });
    if (url === "/api/v1/training/programs/9") {
      return Response.json({
        program: {
          name: "Three moves",
          exercises: names.map((name, index) => ({
            catalogId: index + 1, catalogName: name, plannedSets: 2,
            plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, order: index,
          })),
        },
      });
    }
    return new Response("not found", { status: 404 });
  });
}

/** Exercise cards in list order; the card header is the first <strong> of each card. */
function exerciseCards(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("article"))
    .filter((card) => names.includes(card.querySelector("strong")?.textContent ?? ""));
}

describe("Training program exercise removal", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderEditor() {
    vi.stubGlobal("fetch", programFetch());
    render(<ProgramEditorClient programId={9} />);
    await waitFor(() => expect(exerciseCards()).toHaveLength(3));
  }

  const removeButton = (card: HTMLElement) =>
    Array.from(card.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Remove") as HTMLButtonElement;

  it("keeps the exercise when the person declines the confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await renderEditor();
    fireEvent.click(removeButton(exerciseCards()[0]!));
    expect(confirm).toHaveBeenCalledWith("Remove “Alpha” from the program?");
    expect(exerciseCards()).toHaveLength(3);
  });

  it("removes the exercise only after the person confirms", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderEditor();
    fireEvent.click(removeButton(exerciseCards()[0]!));
    await waitFor(() => expect(exerciseCards()).toHaveLength(2));
    expect(exerciseCards().map((card) => card.querySelector("strong")?.textContent)).toEqual(["Bravo", "Charlie"]);
  });
});
