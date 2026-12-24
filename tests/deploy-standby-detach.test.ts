import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { bashExecutable } from "./helpers/production-release-cutover-fixture";

const deploySh = readFileSync(resolve("scripts/deploy.sh"), "utf8").replace(/\r\n/g, "\n");

describe("standby slot is detached from PostgreSQL and stopped after a verified blue-green commit", () => {
  const helperStart = deploySh.indexOf("bodycast_retire_standby() {");
  const call = 'bodycast_retire_standby "$APP_CONTAINER" "$candidate_container"';
  const callIndex = deploySh.lastIndexOf(call);

  it("defines the helper once and calls it once on each committed path", () => {
    expect(deploySh.split("bodycast_retire_standby() {").length - 1).toBe(1);
    expect(helperStart).toBeGreaterThan(-1);
    expect(deploySh.split(call).length - 1).toBe(2);
    const migrationFree = deploySh.indexOf(call);
    expect(deploySh.lastIndexOf('release_state="COMMITTED"', migrationFree)).toBeGreaterThan(-1);
    expect(deploySh.lastIndexOf('"$ROOT_DIR/scripts/production-traffic-cutover.sh" migration-free-serving', migrationFree)).toBeGreaterThan(-1);
  });

  it("runs only on the blue-green path, after the live route and public probe", () => {
    const guard = 'if [[ "$blue_green_serving" == "true" ]]; then\n  ' + call;
    expect(deploySh).toContain(guard);
    const probe = deploySh.indexOf("bodycast_probe_public_candidate_observational");
    expect(probe).toBeGreaterThan(-1);
    expect(callIndex).toBeGreaterThan(probe);
    expect(callIndex).toBeLessThan(deploySh.indexOf('echo "DEPLOYED_SHA='));
  });

  it("disconnects only the previous serving slot, never the new one, and stops it without removing it", () => {
    const body = deploySh.slice(helperStart, deploySh.indexOf("\n}\n", helperStart));
    expect(body).toContain('if [[ -z "$standby" || "$standby" == "$active" ]]; then');
    expect(body).toContain("docker network disconnect bodycast-backend-prod \"$standby\"");
    expect(body.indexOf('docker stop --time 60 "$standby"')).toBeGreaterThan(body.indexOf("docker network disconnect"));
    expect(body).not.toMatch(/docker (rm|kill)/);
    expect(body).not.toContain("network connect");
  });

  it("reports a failed detach as a warning and does not change the commit or exit status", () => {
    const body = deploySh.slice(helperStart, deploySh.indexOf("\n}\n", helperStart));
    expect(body).toContain("POST-COMMIT WARNING: standby slot");
    expect(body).not.toMatch(/release_failure|exit 1/);
  });
});

describe("old release images are removed after a commit", () => {
  const start = deploySh.indexOf("bodycast_remove_old_images() {");
  const body = deploySh.slice(start, deploySh.indexOf("\n}\n", start));
  const removedTags = (images: string, used: string) => spawnSync(bashExecutable ?? "bash", ["-c", `exec 3>&2
docker() {
  case "$1 $2" in
    "ps --all") echo c1 ;;
    "image ls") [ "\${@: -1}" = bodycast-app ] && printf '%s' "$IMAGES" ;;
    "image rm") echo "rm $3" >&3 ;;
  esac
}
xargs() { printf '%s' "$USED"; }
${body}
}
bodycast_remove_old_images`], { encoding: "utf8", env: { ...process.env, IMAGES: images, USED: used } }).stderr
    .split("\n").filter((line) => line.startsWith("rm ")).map((line) => line.slice(3));

  it.skipIf(bashExecutable === null)("keeps the newest two releases, every image in use and every other tag", () => {
    const images = [
      "latest sha256:e", "rollback-preflight-5-1 sha256:d", "rollback-preflight-4-1 sha256:c", "rollback-preflight-3-1 sha256:c",
      "rollback-preflight-2-1 sha256:b", "deploy-rollback sha256:a", `${"a".repeat(40)} sha256:a`, "rollback-0123abcd sha256:used", "",
    ].join("\n");
    expect(removedTags(images, "sha256:used\n")).toEqual(["bodycast-app:rollback-preflight-2-1", `bodycast-app:${"a".repeat(40)}`]);
  });
});
