import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(path), "utf8").replace(/\r\n/g, "\n");
const primitives = read("scripts/production-route-primitives.sh");
const cutover = read("scripts/production-traffic-cutover.sh");
const deploy = read("scripts/deploy.sh");

describe("schema-change slots follow the captured prior app, not a fixed slot name", () => {
  it("defines the captured-slot helper once, with fail-closed checks", () => {
    expect(primitives.split("bodycast_captured_prior_slot() {").length - 1).toBe(1);
    const body = primitives.slice(primitives.indexOf("bodycast_captured_prior_slot() {"));
    expect(body).toContain('[[ -f "$capture_path" && ! -L "$capture_path" ]]');
    expect(body).toContain("bodycast-app-prod|bodycast-app-candidate");
    expect(body).toContain("Captured prior-app ID does not resolve to an approved slot.");
  });

  it("cutover schema-change branch no longer pins prod as the prior app", () => {
    expect(cutover).toContain('schema_prior_slot="$(bodycast_captured_prior_slot)" || exit 1');
    expect(cutover).not.toMatch(/previous_upstream="bodycast-app-prod"\n\s+candidate_upstream="bodycast-app-candidate"\n\s+previous_container="bodycast-app-prod"/);
  });

  it("deploy schema-change branch derives the previous slot from the capture", () => {
    expect(deploy).toContain('previous_upstream="$(bodycast_captured_prior_slot)" || {');
    expect(deploy).not.toContain('previous_upstream="$(bodycast_captured_prior_slot)" || release_failure 1');
    expect(deploy).not.toMatch(/bodycast_probe_public_maintenance "\$maintenance_marker"\n\s+previous_upstream="bodycast-app-prod"/);
  });

  it("maintenance entry checks the live route upstream, not the default prod slot", () => {
    expect(cutover).not.toContain("if ! bodycast_verify_exact_serving_route; then");
    expect(cutover).toContain('live_serving_upstream="$(bodycast_serving_upstream_from_route_file 2>/dev/null)"');
    expect(cutover).toContain('bodycast_verify_exact_serving_route "$live_serving_upstream"');
  });
});
