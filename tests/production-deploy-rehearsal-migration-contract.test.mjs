import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(resolve("scripts/deploy-rehearsal/migration.sh"), "utf8").replace(/\r\n/g, "\n");
const cleanup = readFileSync(resolve("scripts/deploy-rehearsal/cleanup.sh"), "utf8").replace(/\r\n/g, "\n");
const bootstrap = readFileSync(resolve("scripts/production-empty-install-bootstrap.mjs"), "utf8").replace(/\r\n/g, "\n");
const fixture = readFileSync(resolve("prisma/rehearsal-populated-migration-fixture.sql"), "utf8").replace(/\r\n/g, "\n");

function indexOf(fragment) {
  const index = migration.indexOf(fragment);
  expect(index, `missing populated migration rehearsal contract: ${fragment}`).toBeGreaterThanOrEqual(0);
  return index;
}

describe("populated migration deployment rehearsal contract", () => {
  it("uses the frozen exact prefix and synthetic profile/raw/V7 fixtures before backup and app start", () => {
    expect(migration).toContain("run_populated_migration_rehearsal()");
    expect(migration).toContain("BODYCAST_ISOLATED_REHEARSAL=1");
    expect(migration).toContain("--isolated-populated-baseline");
    expect(bootstrap).toContain('mode === "isolated-populated-baseline" ? prefix : tree.migrations');
    expect(bootstrap).toContain('mode !== "isolated-populated-baseline"');
    expect(bootstrap).toContain('mode === "test" || mode === "isolated-populated-baseline"');
    expect(bootstrap).toContain("applyBaselineWithPsql(database, user, sql)");
    expect(migration).not.toContain("< prisma/empty-install-baseline.sql");
    expect(fixture).toContain('INSERT INTO public."Profile"');
    expect(fixture).toContain('INSERT INTO public."DailyHealthData"');
    expect(fixture).toContain('INSERT INTO public."PhysiologyV7DailyResult"');
    expect(fixture).toContain('"invalidationGeneration" = 4');
    expect(fixture).toContain("\"updatedAt\" = TIMESTAMPTZ '2026-01-01 00:00:00+00'");
    expect(migration.indexOf("--isolated-populated-baseline")).toBeLessThan(indexOf("rehearsal-populated-migration-fixture.sql"));
    expect(indexOf("rehearsal-populated-migration-fixture.sql")).toBeLessThan(indexOf("backup-postgres.mjs"));
    expect(indexOf("backup-postgres.mjs")).toBeLessThan(indexOf("BODYCAST_DEPLOY_SHA=\"$base_sha\""));
  });

  it("uses the existing encrypted backup verifier and a private disposable restore container", () => {
    expect(migration).toContain("--label bodycast.environment=nonproduction --label bodycast.disposable=true");
    expect(migration).toContain("--network gymbeam-internal");
    expect(migration).not.toContain("--publish");
    expect(migration).toContain("verify-postgres-restore.mjs");
    expect(migration).toContain("--confirm-disposable-target nonproduction-disposable");
  });

  it("fails at the real checked-in V7 trigger DDL, then uses Prisma forward recovery", () => {
    expect(migration).toContain("readonly FAILURE_MIGRATION=20261128120000_scope_v7_source_invalidation_by_profile");
    const lock = indexOf("LOCK TABLE public.\\\"HealthSyncSnapshot\\\" IN ACCESS EXCLUSIVE MODE");
    const deploy = indexOf("db_migrate prisma migrate deploy > \"$failure_log\"");
    const cancel = indexOf("SELECT pg_cancel_backend($blocked_pid)");
    const partial = indexOf("partial_ddl=\"$(db_query");
    const resolve = indexOf("db_migrate prisma migrate resolve --rolled-back \"$FAILURE_MIGRATION\"");
    const forward = indexOf("db_migrate prisma migrate deploy\n");
    const verifier = indexOf("--production-schema-postflight");
    expect(lock).toBeLessThan(deploy);
    expect(deploy).toBeLessThan(cancel);
    expect(migration).toContain("JOIN pg_locks l ON l.pid = a.pid");
    expect(migration).toContain(String.raw`c.relname = '\''HealthSyncSnapshot'\''`);
    expect(migration).toContain(String.raw`a.query LIKE '\''CREATE OR REPLACE FUNCTION physiology_v7_daily_source_trigger(%'\''`);
    expect(migration).not.toContain(String.raw`query ILIKE '\''%HealthSyncSnapshot_v7_invalidate_update%'\''`);
    expect(cancel).toBeLessThan(partial);
    expect(partial).toBeLessThan(resolve);
    expect(resolve).toBeLessThan(forward);
    expect(forward).toBeLessThan(verifier);
    expect(migration).toContain("logs IS NOT NULL");
    expect(migration).toContain('[[ "$failed_attempts" == 1 && "$partial_ddl" == 0 ]]');
    expect(migration).toContain("partial_ddl_absent_verified:true");
    expect(migration).toContain('[[ "$fingerprint_after" == "$fingerprint_before" ]]');
    expect(migration).toContain('SET steps = steps WHERE \\"profileId\\" = $profile RETURNING id');
    expect(migration).toContain('V7 invalidation did not advance exactly once for profile $profile');
    expect(migration).toContain('\\"invalidationGeneration\\" = 6');
    expect(migration).toContain("staleFromDate\\\" = '$other_source_date' AND \\\"invalidationGeneration\\\" = 5");
    expect(migration).toContain('updating profile $profile invalidated untouched profile $other_profile');
    expect(migration).toContain('updated_profiles="$updated_profiles $profile"');
    expect(migration).toContain('overwrote profile $other_profile invalidation state');
    expect(migration.slice(migration.indexOf("assert_base_app_healthy() {"), migration.indexOf("docker compose -f docker-compose.prod.yml --profile tools run")))
      .not.toContain('updated_profiles="$updated_profiles $profile"');
    expect(migration).toContain("previous_app_after_migration");
    expect(migration).toContain('--env "BODYCAST_RELEASE_SHA=$release_sha"');
    const postflightCommand = migration.slice(migration.lastIndexOf("docker compose", migration.indexOf("--production-schema-postflight")));
    expect(postflightCommand.indexOf('--env "BODYCAST_RELEASE_SHA=$release_sha"'))
      .toBeLessThan(postflightCommand.indexOf("--entrypoint node migrate"));
    expect(migration.match(/docker rm --force --volumes "\$restore_container"/g)).toHaveLength(2);
    expect(cleanup).toContain("stale_anonymous_volumes");
    expect(cleanup).toContain('[[ "$name" =~ ^[a-f0-9]{64}$ ]]');
    expect(cleanup).toContain("docker ps --all --filter \"volume=$name\"");
  });
});
