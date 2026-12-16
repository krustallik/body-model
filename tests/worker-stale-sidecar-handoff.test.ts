import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bashExecutable } from "./helpers/production-release-cutover-fixture";

// Runs the real worker topology assertion from the cutover script with stubbed docker and role
// lookups, so the test covers the shipped function body rather than a copy of it.
const CUTOVER = path.join(process.cwd(), "scripts", "production-traffic-cutover.sh");
const source = readFileSync(CUTOVER, "utf8").replace(/\r\n/g, "\n");

function extractFunction(name: string): string {
  const start = source.indexOf(`${name}() {`);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end + 3);
}

const PREV_SHA = "5361c317281c8da9fd018a4d6c63f9f1ec86b3f9";
const PREV_IMAGE = `sha256:${"1".repeat(64)}`;
const STALE_SHA = "f442ccd605a28fe470ea68ae396b692e687341cf";
const STALE_IMAGE = `sha256:${"2".repeat(64)}`;
const WORKER_ID = "b".repeat(64);

type Case = {
  previousRole: "web" | "owner";
  workerSha: string;
  workerImage: string;
  workerState: string;
  workerHealth: string;
};

function runAssertion(input: Case): { status: number; stdout: string; stderr: string } {
  const script = [
    extractFunction("bodycast_assert_blue_green_worker_topology"),
    'bodycast_container_role() { case "$1" in bodycast-app-worker-prod) echo owner;; bodycast-app-prod) echo "$STUB_PREV_ROLE";; *) echo web;; esac; }',
    'docker() { case "$1" in image) echo "$STUB_PREV_IMAGE";; ps) echo bodycast-app-worker-prod;; inspect) echo "$STUB_WORKER_FIELDS";; *) echo "unexpected docker $*" >&2; exit 99;; esac; }',
    'bodycast_assert_blue_green_worker_topology bodycast-app-prod "$STUB_PREV_SHA" "$STUB_PREV_IMAGE" bodycast-app-prod bodycast-app-candidate',
    'echo "STATUS=$?"',
    'echo "KIND=${BODYCAST_PREVIOUS_WORKER_OWNER_KIND:-}"',
  ].join("\n");
  const result = spawnSync(bashExecutable as string, ["-c", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      BODYCAST_PREVIOUS_SLOT_IMAGE: "bodycast-app:deploy-rollback",
      STUB_PREV_ROLE: input.previousRole,
      STUB_PREV_IMAGE: PREV_IMAGE,
      STUB_PREV_SHA: PREV_SHA,
      STUB_WORKER_FIELDS: `${WORKER_ID}|${input.workerImage}|${input.workerSha}|${input.workerState}|${input.workerHealth}|unless-stopped`,
    },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

describe.skipIf(!bashExecutable)("worker sidecar handoff topology", () => {
  it("accepts a healthy stale sidecar under a worker-disabled serving app and marks it for replacement", () => {
    const result = runAssertion({
      previousRole: "web",
      workerSha: STALE_SHA,
      workerImage: STALE_IMAGE,
      workerState: "running",
      workerHealth: "healthy",
    });
    expect(result.stdout).toContain("STATUS=0");
    expect(result.stdout).toContain("KIND=sidecar");
    expect(result.stderr).toContain("stale release");
  });

  it("keeps the exact image rule when the serving app is the worker owner", () => {
    const result = runAssertion({
      previousRole: "owner",
      workerSha: STALE_SHA,
      workerImage: STALE_IMAGE,
      workerState: "running",
      workerHealth: "healthy",
    });
    expect(result.stdout).not.toContain("STATUS=0");
    expect(result.stderr).toContain("does not match the previous active slot's exact image/SHA owner");
  });

  it("refuses a stale sidecar that is not a healthy running owner", () => {
    const result = runAssertion({
      previousRole: "web",
      workerSha: STALE_SHA,
      workerImage: STALE_IMAGE,
      workerState: "exited",
      workerHealth: "none",
    });
    expect(result.stdout).not.toContain("STATUS=0");
    expect(result.stderr).toContain("does not match the previous active slot's exact image/SHA owner");
  });

  it("accepts the exact sidecar without the stale-release message", () => {
    const result = runAssertion({
      previousRole: "web",
      workerSha: PREV_SHA,
      workerImage: PREV_IMAGE,
      workerState: "running",
      workerHealth: "healthy",
    });
    expect(result.stdout).toContain("STATUS=0");
    expect(result.stdout).toContain("KIND=sidecar");
    expect(result.stderr).not.toContain("stale release");
  });
});
