import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bashAvailable, createFixture, runFixture } from "./helpers/production-release-cutover-fixture";

describe("profile-scoped traffic diagnostic", () => {
  it.skipIf(!bashAvailable)("rejects missing or invalid profile IDs before Docker commands", () => {
    const fixture = createFixture();
    for (const args of ["", "--profile-id", "--profile-id 0", "--profile-id -7", "--profile-id nope", "--profile-id 2.5"]) {
      const result = runFixture(fixture, `bash scripts/production-traffic-cutover.sh check ${args}`);

      expect(result.status, `${args || "missing profile ID"}: ${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(result.stderr).toContain("check --profile-id <positive integer>");
      expect(existsSync(path.join(fixture.root, "docker.log"))).toBe(false);
    }
  }, 30_000);

  it.skipIf(!bashAvailable)("passes the explicitly requested profile ID to the currentness diagnostic", () => {
    const fixture = createFixture();
    const result = runFixture(fixture, "bash scripts/production-traffic-cutover.sh check --profile-id 37");

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const dockerLog = readFileSync(path.join(fixture.root, "docker.log"), "utf8");
    expect(dockerLog).toContain("/app/scripts/unified-v4-traffic-check.mjs --profile-id 37");
    expect(dockerLog).not.toContain("unified-v4-traffic-check.mjs --profile-id 1");
  }, 30_000);
});
