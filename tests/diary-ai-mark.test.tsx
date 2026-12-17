/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AiMarkFor } from "@/app/calorie-diary/diary-shared";

afterEach(() => cleanup());

describe("AI badge on catalog products", () => {
  it("shows ШІ for a product an agent added, in Ukrainian", () => {
    expect(render(<AiMarkFor product={{ aiAdded: true }} uk />).container.textContent).toBe("ШІ");
  });

  it("shows AI for the same product in English", () => {
    expect(render(<AiMarkFor product={{ aiAdded: true }} uk={false} />).container.textContent).toBe("AI");
  });

  it("shows nothing when the flag is false or missing, so older responses render unchanged", () => {
    expect(render(<AiMarkFor product={{ aiAdded: false }} uk />).container.textContent).toBe("");
    expect(render(<AiMarkFor product={{}} uk />).container.textContent).toBe("");
  });
});
