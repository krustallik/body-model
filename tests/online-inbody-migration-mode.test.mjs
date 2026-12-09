import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { canonicalSha256 } from "../scripts/production-migration-authorization.mjs";
import { assertOnlineInBodyServingTopology, assertPrismaTargetMatchesSignedIdentity } from "../scripts/run-prisma-migrate-with-lock-timeout.mjs";

const now = Date.parse("2026-12-07T12:00:00.000Z");
const hex = (char) => char.repeat(64);
const identity = {
  database: "bodycast", databaseOid: 16384, clusterSystemIdentifier: "7419276301947620311",
  role: "bodycast", serverVersion: "17.11", serverAddress: "172.20.0.2", serverPort: 5432,
};
function dbState(at, activeClientTransactions = []) {
  return {
    identity,
    writerDrain: {
      schemaVersion: 1, observerPid: 222, observerApplicationName: "bodycast-prisma-ddl-guard",
      identityPolicy: "no-other-client-transactions", observedAt: new Date(at).toISOString(), activeClientTransactions,
    },
  };
}
function topology(at = new Date(now).toISOString(), overrides = {}) {
  return {
    schemaVersion: 1, contract: "bodycast-compose-internal-db-pre-maintenance-v1", ready: true, blockers: [], observedAt: at,
    app: { state: "running", health: "healthy", containerId: hex("1"), imageId: `sha256:${hex("2")}`,
      releaseSha: "a".repeat(40), role: "serving" },
    database: { containerId: hex("3"), name: "bodycast" },
    routeFile: { verified: true, servingResponse: true, maintenanceResponse: false, containsReverseProxy: true,
      sha256: hex("4") },
    caddy: { name: "bodycast-caddy", state: "running", configValidated: true },
    ...overrides,
  };
}
function onlineReport(at = new Date(now).toISOString(), top = topology(at)) {
  return {
    identity,
    conflictingLocks: [], preparedTransactions: [],
    writerDrain: { schemaVersion: 1, observerPid: 18, observerApplicationName: "bodycast-production-preflight",
      observedAt: at, activeClientBackends: [{ pid: 44, applicationName: "bodycast-web" }], topology: top },
  };
}
function onlineReceipt(report = onlineReport()) {
  return {
    executionMode: "online-expansion", manifestId: "training-session-context-v1",
    pending: ["20261206120000_store_inbody_report_data", "20261209120000_allow_inbody_bridged_unknown_intervals", "20261209130000_training_refresh_daily_recalculation_date"],
    productionIdentityDigest: canonicalSha256(identity),
    finalOnlineDatabaseObservedAt: report.writerDrain.observedAt,
    finalOnlineTopologyObservedAt: report.writerDrain.topology.observedAt,
    finalWriterDrainDigest: canonicalSha256(report.writerDrain),
    finalWriterTopologyDigest: canonicalSha256(report.writerDrain.topology),
  };
}

describe("online InBody DDL handoff", () => {
  it("keeps maintenance mode's zero-transaction check unchanged", () => {
    const maintenanceReceipt = { productionIdentityDigest: canonicalSha256(identity) };
    expect(assertPrismaTargetMatchesSignedIdentity(maintenanceReceipt, dbState(now), now)).toBe(true);
    expect(() => assertPrismaTargetMatchesSignedIdentity(maintenanceReceipt,
      dbState(now, [{ pid: 44, applicationName: "bodycast-web" }]), now)).toThrow("writer-drain predicates failed");
  });

  it("accepts exact online mode with active app transactions and rejects other modes or migration sets", () => {
    const activeTransactions = [{ present: true }, { present: true }];
    const receipt = onlineReceipt();
    expect(assertPrismaTargetMatchesSignedIdentity(receipt, dbState(now, activeTransactions), now)).toBe(true);
    for (const invalid of [
      { ...receipt, executionMode: "maintenance" },
      { ...receipt, executionMode: "some-other-mode" },
      { ...receipt, manifestId: "auth-multiuser-v1" },
      { ...receipt, pending: ["20261206120000_other_migration"] },
      { ...receipt, finalOnlineTopologyObservedAt: undefined },
    ]) {
      expect(() => assertPrismaTargetMatchesSignedIdentity(invalid, dbState(now, activeTransactions), now)).toThrow("checks=");
    }
    expect(() => assertPrismaTargetMatchesSignedIdentity(receipt,
      dbState(now - 31_000, activeTransactions), now)).toThrow("checks=");
  });

  it("requires a fresh unchanged healthy app and serving route without DDL blockers", () => {
    const report = onlineReport();
    const receipt = onlineReceipt(report);
    const preflight = { writerDrain: { topology: topology(new Date(now - 10_000).toISOString()) } };
    expect(assertOnlineInBodyServingTopology(receipt, preflight, report, now)).toBe(true);
    const maintenanceRoute = onlineReport(new Date(now).toISOString(), topology(new Date(now).toISOString(), {
      routeFile: { verified: true, servingResponse: false, maintenanceResponse: true, containsReverseProxy: false, sha256: hex("4") },
    }));
    expect(() => assertOnlineInBodyServingTopology(onlineReceipt(maintenanceRoute), preflight, maintenanceRoute, now)).toThrow("without a maintenance route");
    const withLock = { ...report, conflictingLocks: [{ present: true }] };
    expect(() => assertOnlineInBodyServingTopology(onlineReceipt(withLock), preflight, withLock, now)).toThrow("without a maintenance route");
    const changedApp = onlineReport(new Date(now).toISOString(), topology(new Date(now).toISOString(), {
      app: { ...topology().app, containerId: hex("a") },
    }));
    expect(() => assertOnlineInBodyServingTopology(onlineReceipt(changedApp), preflight, changedApp, now)).toThrow("without a maintenance route");
    const wrongMode = { ...receipt, executionMode: "maintenance" };
    expect(() => assertOnlineInBodyServingTopology(wrongMode, preflight, report, now)).toThrow("without a maintenance route");
  });

  it("selects online reporting without changing the existing maintenance drain branch", async () => {
    const script = await readFile(new URL("../scripts/deploy-migrate.sh", import.meta.url), "utf8");
    const prismaGuard = await readFile(new URL("../scripts/run-prisma-migrate-with-lock-timeout.mjs", import.meta.url), "utf8");
    expect(script).toContain('online-inbody-expansion)');
    expect(script).toContain('export BODYCAST_ONLINE_INBODY_EXPANSION=1');
    expect(script).toContain('if [[ "$REQUESTED_MODE" == "maintenance" ]]; then');
    expect(script).toContain('bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert');
    expect(script).toContain('--env "BODYCAST_MIGRATION_EXECUTION_MODE=$SIGNED_EXECUTION_MODE"');
    expect(script).toContain('Production migration blocked: online-inbody-expansion is restricted to training-session-context-v1.');
    expect(script.indexOf("exactOnlinePending")).toBeGreaterThan(-1);
    expect(script.indexOf("exactOnlinePending")).toBeLessThan(script.indexOf("bodycast_acquire_production_release_lock"));
    expect(prismaGuard).toContain("the exact InBody reportData migration cannot execute in maintenance mode.");
  });
});
