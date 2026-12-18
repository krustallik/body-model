import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const deploy = readFileSync(path.join(root, "scripts/deploy.sh"), "utf8").replace(/\r\n/g, "\n");
const cutover = readFileSync(path.join(root, "scripts/production-traffic-cutover.sh"), "utf8").replace(/\r\n/g, "\n");

describe("glossary-import-v1 migration-free marker gate", () => {
  it("deploy accepts only the schema-applied glossary marker that the candidate descends from without new migrations", () => {
    const arm = deploy.slice(deploy.indexOf("    glossary-import-v1)"), deploy.indexOf("    *)\n      echo \"Migration-free serving is blocked"));
    expect(arm).toContain('"$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied"');
    expect(arm).toContain('"$BODYCAST_MARKER_RELEASE_SHA" =~ ^[a-f0-9]{40}$');
    expect(arm).toContain('git merge-base --is-ancestor "$BODYCAST_MARKER_RELEASE_SHA" "$DEPLOY_SHA"');
    expect(arm).toContain('git diff --quiet "$BODYCAST_MARKER_RELEASE_SHA" "$DEPLOY_SHA" -- prisma/migrations');
    expect(arm).toContain("migration_free_marker_mode=glossary");
    expect(arm).not.toContain("app-ready");
  });

  it("deploy skips the schema handoff check and any marker advance for the glossary mode", () => {
    expect(deploy).toContain('if [[ "$migration_free_marker_mode" != "glossary" ]]; then');
    expect(deploy).toContain('&& ( "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" || "$migration_free_marker_mode" == "glossary" ) ) \\');
    // The handoff --apply path stays limited to Auth and Training.
    expect(deploy).toMatch(/\[\[ "\$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" \\\n  && \( "\$migration_free_marker_mode" == "auth" \|\| "\$migration_free_marker_mode" == "training" \) \]\]; then\n  if \[\[ "\$blue_green_serving" == "true" \]\]; then/);
  });

  it("deploy checks glossary lineage and cutover retains its schema-applied marker", () => {
    expect(cutover).toContain('"$migration_free_marker_mode" == "training" || "$migration_free_marker_mode" == "glossary" ]] || {');
    const deployBranch = deploy.slice(deploy.indexOf("    glossary-import-v1)"), deploy.indexOf('    *)\n      echo "Migration-free serving is blocked'));
    expect(deployBranch).toContain('git merge-base --is-ancestor "$BODYCAST_MARKER_RELEASE_SHA" "$DEPLOY_SHA"');
    expect(deployBranch).toContain('git diff --quiet "$BODYCAST_MARKER_RELEASE_SHA" "$DEPLOY_SHA" -- prisma/migrations');
    const branch = cutover.slice(cutover.indexOf('elif [[ "$migration_free_marker_mode" == "glossary" ]]; then'));
    expect(branch).toContain('"$BODYCAST_MARKER_MANIFEST_ID" == "glossary-import-v1"');
    expect(branch).toContain('"$BODYCAST_MARKER_STATE" == "schema-applied"');
    expect(branch).toContain('route_marker_sha_arg=""');
    expect(branch).toContain('route_marker_state_arg=""');
  });

  it("cutover retains the glossary marker after serving instead of clearing it", () => {
    const retain = cutover.slice(cutover.indexOf('elif [[ "$migration_free_marker_mode" == "glossary" ]]; then\n    # The glossary import marker'));
    expect(retain).toContain("Glossary schema lineage retained at schema-applied");
    const glossaryAt = cutover.indexOf('elif [[ "$migration_free_marker_mode" == "glossary" ]]; then\n    # The glossary import marker');
    const clearCallAt = cutover.indexOf('if ! clear_bodycast_release_marker "$expected_release_sha" "app-ready" "$marker_digest"');
    expect(glossaryAt).toBeGreaterThan(-1);
    expect(clearCallAt).toBeGreaterThan(glossaryAt);
  });

  it("cutover publishes with the app-ready candidate compare for auth, training, and none, and with no compare for glossary", () => {
    expect(cutover).toContain('local route_marker_sha_arg="$expected_release_sha" route_marker_state_arg="app-ready"');
    expect(cutover).toContain('publish_candidate_route "$route_marker_sha_arg" "$marker_digest" "$route_marker_state_arg"');
    expect(cutover).not.toContain('publish_candidate_route "$expected_release_sha" "$marker_digest" "app-ready"');
  });

  const bashAvailable = (() => {
    try { execFileSync("bash", ["-c", "true"], { stdio: "ignore" }); return true; } catch { return false; }
  })();
  it.skipIf(!bashAvailable)("both edited scripts parse as bash", () => {
    for (const file of ["scripts/deploy.sh", "scripts/production-traffic-cutover.sh"]) {
      execFileSync("bash", ["-n", path.join(root, file)], { stdio: "pipe" });
    }
  });
});
