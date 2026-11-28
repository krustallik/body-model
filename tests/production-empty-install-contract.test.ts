import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(resolve(".github/workflows/deploy-production.yml"), "utf8").replace(/\r\n/g, "\n");
const deployGate = readFileSync(resolve("scripts/ci/production-deploy-gate.ts"), "utf8");

describe("fresh empty install release mode", () => {
  it("remains unavailable until a supported bootstrap contract passes isolated rehearsal", () => {
    expect(workflow).not.toContain("fresh_empty_install");
    expect(workflow).not.toContain("fresh-empty-install");
    expect(workflow).not.toContain("production-empty-install-host.sh");
    expect(deployGate).not.toContain("freshEmptyInstall");
    expect(deployGate).not.toContain("fresh-empty-install");
  });
});
