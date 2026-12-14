import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const deploySh = readFileSync(resolve("scripts/deploy.sh"), "utf8").replace(/\r\n/g, "\n");

describe("standby slot is detached from PostgreSQL after a verified blue-green commit", () => {
  const helperStart = deploySh.indexOf("bodycast_detach_standby_from_database() {");
  const call = 'bodycast_detach_standby_from_database "$APP_CONTAINER" "$candidate_container"';
  const callIndex = deploySh.indexOf(call);

  it("defines the helper and calls it exactly once", () => {
    expect(helperStart).toBeGreaterThan(-1);
    expect(deploySh.split(call).length - 1).toBe(1);
  });

  it("runs only on the blue-green path, after the live route and public probe", () => {
    const guard = 'if [[ "$blue_green_serving" == "true" ]]; then\n  ' + call;
    expect(deploySh).toContain(guard);
    const probe = deploySh.indexOf("bodycast_probe_public_candidate_observational");
    expect(probe).toBeGreaterThan(-1);
    expect(callIndex).toBeGreaterThan(probe);
    expect(callIndex).toBeLessThan(deploySh.indexOf('echo "DEPLOYED_SHA='));
  });

  it("disconnects only the previous serving slot, never the new one, and never stops or removes it", () => {
    const body = deploySh.slice(helperStart, deploySh.indexOf("\n}\n", helperStart));
    expect(body).toContain('if [[ -z "$standby" || "$standby" == "$active" ]]; then');
    expect(body).toContain("docker network disconnect bodycast-backend-prod \"$standby\"");
    expect(body).not.toMatch(/docker (stop|rm|kill)/);
    expect(body).not.toContain("network connect");
  });

  it("reports a failed detach as a warning and does not change the commit or exit status", () => {
    const body = deploySh.slice(helperStart, deploySh.indexOf("\n}\n", helperStart));
    expect(body).toContain("POST-COMMIT WARNING: standby slot");
    expect(body).not.toMatch(/release_failure|exit 1/);
  });
});
