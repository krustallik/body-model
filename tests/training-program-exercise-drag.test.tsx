/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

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

function exerciseRows(): HTMLElement[] {
  return exerciseCards();
}

function currentOrder(): string[] {
  return exerciseCards().map((card) => card.querySelector("strong")?.textContent ?? "?");
}

function pointerEvent(type: string, init: { clientY: number; pointerId?: number; button?: number }): Event {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { clientY: init.clientY, pointerId: init.pointerId ?? 1, button: init.button ?? 0 });
  return event;
}

describe("Training program exercise drag", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    navigation.push.mockReset();
    navigation.refresh.mockReset();
  });

  async function renderEditor() {
    vi.stubGlobal("fetch", programFetch());
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const index = exerciseCards().indexOf(this as HTMLElement);
      const top = index < 0 ? 0 : index * 100;
      return { top, bottom: top + 80, left: 0, right: 0, width: 0, height: 80, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    render(<ProgramEditorClient programId={9} />);
    await waitFor(() => expect(exerciseCards()).toHaveLength(3));
    // Drag listeners attach in a passive effect that runs after the cards render; flush it so a
    // slow runner cannot dispatch pointer events before the editor is listening.
    await act(async () => {});
  }

  it("keeps the dragged card opaque, moves it with the pointer, and previews the shift", async () => {
    await renderEditor();
    const [alpha, bravo, charlie] = exerciseRows() as [HTMLElement, HTMLElement, HTMLElement];

    act(() => { alpha.dispatchEvent(pointerEvent("pointerdown", { clientY: 10 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointermove", { clientY: 220 })); });

    expect(alpha.dataset.dragging).toBe("true");
    expect(alpha.style.transform).toBe("translate3d(0, 210px, 0)");
    expect(alpha.style.opacity).toBe("");
    expect(bravo.style.transform).toBe("translate3d(0, -100px, 0)");
    expect(charlie.dataset.dropTarget).toBe("true");
    expect(charlie.style.transform).toBe("translate3d(0, -100px, 0)");
    expect(currentOrder()).toEqual(names);
  });

  it("moves the held card to the target slot and shifts intermediate cards on release", async () => {
    await renderEditor();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(pointerEvent("pointerdown", { clientY: 10 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointermove", { clientY: 220 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointerup", { clientY: 220 })); });

    expect(currentOrder()).toEqual(["Bravo", "Charlie", "Alpha"]);
    expect(exerciseRows()[0]!.dataset.dragging).toBeUndefined();
  });

  it("leaves the order unchanged when the pointer is released over no other card", async () => {
    await renderEditor();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(pointerEvent("pointerdown", { clientY: 10 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointermove", { clientY: 150 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointermove", { clientY: 500 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointerup", { clientY: 500 })); });

    expect(currentOrder()).toEqual(names);
  });

  it("cancels without swapping when the browser cancels the pointer", async () => {
    await renderEditor();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(pointerEvent("pointerdown", { clientY: 10 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointermove", { clientY: 220 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointercancel", { clientY: 220 })); });

    expect(currentOrder()).toEqual(names);
    expect(alpha.dataset.dragging).toBeUndefined();
  });

  it("does not start a drag from a button, so arrow controls keep working", async () => {
    await renderEditor();
    const [alpha] = exerciseRows() as [HTMLElement];
    const up = alpha.querySelector("button") as HTMLButtonElement;

    act(() => { up.dispatchEvent(pointerEvent("pointerdown", { clientY: 10 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointermove", { clientY: 220 })); });
    act(() => { window.dispatchEvent(pointerEvent("pointerup", { clientY: 220 })); });

    expect(currentOrder()).toEqual(names);
  });
});

function touchEvent(type: string, touches: Array<{ identifier: number; clientY: number }>): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { changedTouches: touches });
  return event;
}

function touchPointer(type: string, init: { clientY: number; pointerId?: number }): Event {
  return Object.assign(pointerEvent(type, { ...init, button: 0 }), { pointerType: "touch" });
}

describe("Training program exercise drag with a finger", () => {
  let afterEachInnerHeight = 0;
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    if (afterEachInnerHeight) Object.defineProperty(window, "innerHeight", { configurable: true, value: afterEachInnerHeight });
    afterEachInnerHeight = 0;
    navigation.push.mockReset();
    navigation.refresh.mockReset();
  });

  async function renderEditorForTouch() {
    vi.stubGlobal("fetch", programFetch());
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const index = exerciseCards().indexOf(this as HTMLElement);
      const top = index < 0 ? 0 : index * 100;
      return { top, bottom: top + 80, left: 0, right: 0, width: 0, height: 80, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    render(<ProgramEditorClient programId={9} />);
    await waitFor(() => expect(exerciseCards()).toHaveLength(3));
    // Drag listeners attach in a passive effect that runs after the cards render; flush it so a
    // slow runner cannot dispatch pointer events before the editor is listening.
    await act(async () => {});
  }

  it("lifts the card only after a hold, then follows the finger and swaps on lift", async () => {
    await renderEditorForTouch();
    vi.useFakeTimers();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(touchPointer("pointerdown", { clientY: 10 })); });
    act(() => { alpha.dispatchEvent(touchEvent("touchstart", [{ identifier: 7, clientY: 10 }])); });
    expect(alpha.dataset.dragging).toBeUndefined();

    act(() => { vi.advanceTimersByTime(300); });
    expect(alpha.dataset.dragging).toBe("true");

    const move = touchEvent("touchmove", [{ identifier: 7, clientY: 220 }]);
    act(() => { window.dispatchEvent(move); });
    expect(move.defaultPrevented).toBe(true);
    expect(alpha.style.transform).toBe("translate3d(0, 210px, 0)");

    act(() => { window.dispatchEvent(touchPointer("pointerup", { clientY: 220 })); });
    expect(currentOrder()).toEqual(["Bravo", "Charlie", "Alpha"]);
  });

  it("treats a quick swipe as a scroll: no lift, no swap, and the page is not held back", async () => {
    await renderEditorForTouch();
    vi.useFakeTimers();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(touchPointer("pointerdown", { clientY: 300 })); });
    act(() => { alpha.dispatchEvent(touchEvent("touchstart", [{ identifier: 3, clientY: 300 }])); });
    act(() => { window.dispatchEvent(touchPointer("pointermove", { clientY: 200 })); });
    act(() => { vi.advanceTimersByTime(300); });
    const move = touchEvent("touchmove", [{ identifier: 3, clientY: 200 }]);
    act(() => { window.dispatchEvent(move); });
    act(() => { window.dispatchEvent(touchPointer("pointerup", { clientY: 200 })); });

    expect(alpha.dataset.dragging).toBeUndefined();
    expect(move.defaultPrevented).toBe(false);
    expect(currentOrder()).toEqual(names);
  });

  it("does not block a second finger that is scrolling the page", async () => {
    await renderEditorForTouch();
    vi.useFakeTimers();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(touchPointer("pointerdown", { clientY: 10 })); });
    act(() => { alpha.dispatchEvent(touchEvent("touchstart", [{ identifier: 1, clientY: 10 }])); });
    act(() => { vi.advanceTimersByTime(300); });

    const otherFinger = touchEvent("touchmove", [{ identifier: 2, clientY: 400 }]);
    act(() => { window.dispatchEvent(otherFinger); });
    expect(otherFinger.defaultPrevented).toBe(false);
    expect(alpha.dataset.dragging).toBe("true");

    act(() => { window.dispatchEvent(touchEvent("touchend", [{ identifier: 1, clientY: 10 }])); });
    expect(alpha.dataset.dragging).toBeUndefined();
    expect(currentOrder()).toEqual(names);
  });

  it("scrolls the page by itself while the lifted card rests at the bottom edge", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    afterEachInnerHeight = originalInnerHeight;
    await renderEditorForTouch();
    vi.useFakeTimers();
    const [alpha] = exerciseRows() as [HTMLElement];

    act(() => { alpha.dispatchEvent(touchPointer("pointerdown", { clientY: 100 })); });
    act(() => { alpha.dispatchEvent(touchEvent("touchstart", [{ identifier: 5, clientY: 100 }])); });
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { window.dispatchEvent(touchEvent("touchmove", [{ identifier: 5, clientY: 790 }])); });

    act(() => { frames.shift()?.(0); });
    expect(scrollBy).toHaveBeenCalledWith(0, expect.any(Number));
    expect(scrollBy.mock.calls[0]![1]).toBeGreaterThan(0);
  });
});
