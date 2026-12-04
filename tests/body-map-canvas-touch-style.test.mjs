import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const stylesheetPath = new URL("../src/components/body-map/body-map-experience.module.css", import.meta.url);

describe("Body Map canvas touch-action", () => {
  it("keeps touch gestures on the scene when the renderer sets inline touch-action:auto", () => {
    const root = postcss.parse(readFileSync(stylesheetPath, "utf8"));
    let canvasRule;
    root.walkRules((rule) => {
      if (rule.selector.split(",").some((selector) => selector.trim() === ".viewer canvas")) canvasRule = rule;
    });
    expect(canvasRule, "Body Map canvas rule is present").toBeDefined();

    const touchAction = canvasRule?.nodes?.find((node) => node.type === "decl" && node.prop === "touch-action");
    expect(touchAction?.value).toBe("none");
    expect(touchAction?.important).toBe(true);

    const dom = new JSDOM(`<style>${canvasRule?.toString()}</style><div class="viewer"><canvas style="touch-action: auto"></canvas></div>`);
    const canvas = dom.window.document.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(dom.window.getComputedStyle(canvas).touchAction).toBe("none");
    dom.window.close();
  });
});
