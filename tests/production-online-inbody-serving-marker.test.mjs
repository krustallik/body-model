import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Regression: the online InBody serving handoff stalled because the migration-free
// verifier only admitted a V3 Training marker. When the reviewed migration SHA equals
// the candidate SHA, the handoff returns "not-needed", the candidate writes a V2
// app-ready marker, and the verifier rejected it. The online branch must admit exactly
// that V2 app-ready state and nothing else; the V3 Training path stays unchanged.
const cutover = readFileSync(new URL("../scripts/production-traffic-cutover.sh", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");

function migrationFreeMarkerBlock() {
  const start = cutover.indexOf('if [[ "$migration_free_marker_mode" == "auth" ]]; then');
  // The block ends at the V3 digest gate, the last statement of the verifier branch.
  const end = cutover.indexOf("Schema handoff marker digest is invalid.", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return cutover.slice(start, end);
}

describe("online InBody serving marker admission in the migration-free verifier", () => {
  it("admits the online V2 app-ready marker only for the exact candidate SHA", () => {
    const block = migrationFreeMarkerBlock();
    expect(block).toContain('elif [[ "${BODYCAST_ONLINE_INBODY_EXPANSION:-0}" == "1" \\');
    expect(block).toContain('&& "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" ]]; then');
    expect(block).toContain('[[ "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \\');
    expect(block).toContain('&& "$BODYCAST_MARKER_STATE" == "app-ready" \\');
    expect(block).toContain('&& "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]] || {');
    expect(block).toContain("Online InBody serving requires the exact V2 app-ready Training marker for the candidate SHA.");
  });

  it("keeps the ordinary Training path on the V3 handoff requirement", () => {
    const block = migrationFreeMarkerBlock();
    expect(block).toContain('[[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \\');
    expect(block).toContain("Training migration-free serving requires a Training V3 handoff marker.");
  });

  it("runs the V3 app-ready, handoff-check, and digest gates only for V3 markers", () => {
    const block = migrationFreeMarkerBlock();
    expect(block).toContain('if [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" ]]; then');
    expect(block).toContain('"$BODYCAST_MARKER_DEPLOY_SHA" == "$expected_release_sha" ]] || {');
    expect(block).toContain("production-schema-deploy-handoff.mjs\" --check");
  });

  it("never admits the online V2 marker for a candidate SHA other than its own", () => {
    const block = migrationFreeMarkerBlock();
    // The V2 branch must compare against the expected candidate SHA, not a bare state check.
    expect(block).toContain('"$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]] || {');
  });
});
