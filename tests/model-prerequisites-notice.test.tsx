// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { hasMissingModelPrerequisites, ModelPrerequisitesNotice } from "@/components/model-prerequisites-notice";

afterEach(cleanup);

describe("model prerequisites notice", () => {
  it("lists the missing profile fields, weigh-ins, the next step and that no history is needed", () => {
    render(<ModelPrerequisitesNotice prerequisites={{ missingProfileFields: ["sex", "heightCm"], weighInCount: 0 }} uk />);
    expect(screen.getByText("У профілі бракує: стать, зріст.")).toBeTruthy();
    expect(screen.getByText("Немає жодного зважування.")).toBeTruthy();
    expect(screen.getByText(/потім натисніть «Запустити модель»/)).toBeTruthy();
    expect(screen.getByText(/Історії для підлаштування не потрібно/)).toBeTruthy();
  });

  it("speaks English and says to just start when nothing is missing", () => {
    render(<ModelPrerequisitesNotice prerequisites={{ missingProfileFields: [], weighInCount: 2 }} uk={false} />);
    expect(screen.getByText("The model has not been created yet.")).toBeTruthy();
    expect(screen.getByText("Press “Start model”.")).toBeTruthy();
  });

  it("only counts a profile field or the first weigh-in as something fixable", () => {
    expect(hasMissingModelPrerequisites(null)).toBe(false);
    expect(hasMissingModelPrerequisites({ missingProfileFields: [], weighInCount: 3 })).toBe(false);
    expect(hasMissingModelPrerequisites({ missingProfileFields: ["sex"], weighInCount: 3 })).toBe(true);
    expect(hasMissingModelPrerequisites({ missingProfileFields: [], weighInCount: 0 })).toBe(true);
  });
});
