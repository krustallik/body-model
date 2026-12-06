import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetScript = readFileSync(path.join(repoRoot, "scripts/production-db-target.sh"), "utf8");

describe("production DB read-only report input", () => {
  it("renders a read-only report query for the requested Auth schema manifest", () => {
    const sql = execFileSync(process.execPath, [
      path.join(repoRoot, "scripts/production-db-preflight.mjs"),
      "--manifest",
      "auth-multiuser-v1",
    ], { cwd: repoRoot, encoding: "utf8" });

    expect(sql.trimStart()).toMatch(/^BEGIN READ ONLY;/);
    expect(sql).toContain("SELECT json_build_object(");
    expect(sql.trimEnd()).toMatch(/COMMIT;$/);
  });

  it("feeds generated SQL through psql stdin in every report mode", () => {
    expect(targetScript).toContain('printf \'%s\\n\' "$sql" | docker exec -i');
    expect(targetScript).toContain("--file=-");
    expect(targetScript).toContain('BODYCAST_PREFLIGHT_SQL_FILE:-');
    expect(targetScript).toContain('[[ -f "$BODYCAST_PREFLIGHT_SQL_FILE" && ! -L "$BODYCAST_PREFLIGHT_SQL_FILE" ]]');

    for (const mode of ["--preflight)", "--pre-maintenance-snapshot)", "--previous-app-compatibility-snapshot)"]) {
      const start = targetScript.indexOf(`  ${mode}`);
      expect(start).toBeGreaterThanOrEqual(0);
      const end = targetScript.indexOf("\n  --", start + 1);
      const section = targetScript.slice(start, end < 0 ? targetScript.length : end);
      expect(section).toContain("run_readonly_db_report");
    }
  });

  it("uses the digest-verified staged SQL for the remote pre-maintenance snapshot", async () => {
    const workflow = readFileSync(path.join(repoRoot, ".github/workflows/production-migration-preflight.yml"), "utf8");
    expect(workflow).toContain('BODYCAST_PREFLIGHT_SQL_FILE="$stage/pre-maintenance.sql"');
    expect(workflow).toContain('-C "$RUNNER_TEMP" pre-maintenance.sql');
  });

  it("identifies which read-only topology fence failed without loosening it", () => {
    expect(targetScript).toContain("Pre-maintenance topology check failed before the read-only database snapshot");
    expect(targetScript).toContain("Pre-maintenance topology check failed after the read-only database snapshot");
    expect(targetScript).toContain("Production app, database, Caddy, or route topology changed during the read-only pre-maintenance snapshot.");
  });

});
