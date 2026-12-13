/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "en", intlLocale: "en-US" }) }));

import { WorkCategoryHelper } from "@/components/work-category-helper";

describe("WorkCategoryHelper", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    } });
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.restoreAllMocks();
  });

  it("asks sequential work questions and returns only an existing category", async () => {
    const onRecommend = vi.fn();
    const user = userEvent.setup();
    render(<WorkCategoryHelper onRecommend={onRecommend} />);
    await user.click(screen.getByRole("button", { name: "Help me choose a level" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("How much do you move during most of a typical shift?")));

    const nextQuestions = [
      "Which work positions best describe most of the shift?",
      "How physically demanding are the repeated tasks?",
      "What do you usually carry, push, or pull?",
    ];
    for (const [index, answer] of [
      "Mostly in one place",
      "Mostly stable standing or light hand tasks",
      "Little effort beyond standing and light movement",
      "None or occasional light items",
    ].entries()) {
      await user.click(screen.getByRole("radio", { name: answer }));
      await user.click(screen.getByRole("button", { name: "Next" }));
      if (index < nextQuestions.length) {
        await waitFor(() => expect(document.activeElement).toBe(screen.getByText(nextQuestions[index])));
      }
    }

    expect(screen.getByRole("heading", { name: "Very light / mostly waiting" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Very light / mostly waiting" })));
    await user.click(screen.getByRole("button", { name: "Use recommendation" }));
    expect(onRecommend).toHaveBeenCalledExactlyOnceWith("standingLight");
    expect(onRecommend.mock.calls[0]).toHaveLength(1);
  });

  it("never lists the answers from lightest to heaviest and keeps the order while the dialog is open", async () => {
    const canonical = ["Mostly in one place", "Walk between tasks from time to time", "Move frequently through most of the shift", "It varies or I am not sure"];
    const user = userEvent.setup();
    render(<WorkCategoryHelper onRecommend={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Help me choose a level" }));
    const shown = () => screen.getAllByRole("radio").map((radio) => canonical.indexOf((radio.closest("label")?.textContent ?? "").trim()));
    const first = shown();
    expect(first[3]).toBe(3);
    const scored = first.slice(0, 3);
    expect([...scored].sort()).toEqual([0, 1, 2]);
    expect(scored).not.toEqual([0, 1, 2]);
    expect(scored).not.toEqual([2, 1, 0]);
    await user.click(screen.getByRole("radio", { name: canonical[0] }));
    expect(shown()).toEqual(first);
  });

  it("still recommends the closest level when some answers are unsure", async () => {
    const onRecommend = vi.fn();
    const user = userEvent.setup();
    render(<WorkCategoryHelper onRecommend={onRecommend} />);
    await user.click(screen.getByRole("button", { name: "Help me choose a level" }));

    for (const answer of [
      "It varies or I am not sure",
      "Mostly stable standing or light hand tasks",
      "Little effort beyond standing and light movement",
      "None or occasional light items",
    ]) {
      await user.click(screen.getByRole("radio", { name: answer }));
      await user.click(screen.getByRole("button", { name: "Next" }));
    }

    expect(screen.getByRole("heading", { name: "Very light / mostly waiting" })).toBeTruthy();
    expect(screen.getByText(/this level is an estimate/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Very light / mostly waiting" })));
    await user.click(screen.getByRole("button", { name: "Use recommendation" }));
    expect(onRecommend).toHaveBeenCalledExactlyOnceWith("standingLight");
  });
});
