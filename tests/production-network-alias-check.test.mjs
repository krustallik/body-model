import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const script = new URL("../scripts/production-network-alias-check.mjs", import.meta.url);
const app = "a".repeat(64);
const stale = "b".repeat(64);
const network = (containers) => JSON.stringify([{ Containers: containers }]);

function check(alias, expectedId, containers) {
  return spawnSync(process.execPath, [script.pathname, alias, expectedId], {
    input: network(containers), encoding: "utf8",
  });
}

describe("production app-slot DNS alias guard", () => {
  it("accepts only the requested alias on its exact Compose slot", () => {
    const result = check("bodycast-app-prod", app, {
      [app]: { Name: "bodycast-app-prod", Aliases: ["bodycast-app-prod", "app"] },
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("unique");
  });

  it("blocks stale rollback aliases, including an alias on the wrong container", () => {
    expect(check("bodycast-app-prod", app, {
      [app]: { Name: "bodycast-app-prod", Aliases: ["bodycast-app-prod"] },
      [stale]: { Name: "bodycast-app-rollback-old", Aliases: ["bodycast-app-prod"] },
    }).status).not.toBe(0);
    expect(check("bodycast-app-candidate", "", {
      [stale]: { Name: "bodycast-app-rollback-old", Aliases: ["bodycast-app-candidate"] },
    }).status).not.toBe(0);
  });

  it("fails closed when the expected rollback slot is missing or inspection is malformed", () => {
    expect(check("bodycast-app-prod", app, {}).status).not.toBe(0);
    expect(spawnSync(process.execPath, [script.pathname, "bodycast-app-prod", ""], {
      input: "{}", encoding: "utf8",
    }).status).not.toBe(0);
  });
});
