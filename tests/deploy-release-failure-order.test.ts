import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = readFileSync(path.join(process.cwd(), "scripts/deploy.sh"), "utf8").split(/\r?\n/);

describe("deploy.sh release failure handler order", () => {
  const definitionLine = script.findIndex((line) => line === "release_failure() {");

  it("defines release_failure exactly once", () => {
    expect(definitionLine).toBeGreaterThan(-1);
    expect(script.filter((line) => line === "release_failure() {")).toHaveLength(1);
  });

  it("never calls release_failure before its definition", () => {
    const callsBeforeDefinition = script
      .slice(0, definitionLine)
      .map((line, index) => ({ line, index: index + 1 }))
      .filter(({ line }) => /\brelease_failure\b/.test(line));
    expect(callsBeforeDefinition).toEqual([]);
  });

  it("keeps the slot-selection failure before any change as an explicit exit", () => {
    const slotLine = script.findIndex((line) => line.includes('previous_upstream="$(bodycast_captured_prior_slot)"'));
    expect(slotLine).toBeGreaterThan(-1);
    expect(script[slotLine]).toContain("|| {");
    expect(script[slotLine + 2]).toMatch(/^\s*exit 1$/);
  });
});
