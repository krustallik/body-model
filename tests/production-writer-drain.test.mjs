import { describe, expect, it } from "vitest";
import { canonicalSha256 } from "../scripts/production-migration-authorization.mjs";
import {
  PRODUCTION_WRITER_TOPOLOGY_CONTRACT,
  PRODUCTION_ISOLATED_APP_TOPOLOGY_CONTRACT,
  PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT,
  assertFreshWriterDrain,
  evaluateProductionPreMaintenanceReadiness,
  evaluateProductionPreMaintenanceTopology,
  evaluateProductionWriterDrain,
  evaluateProductionWriterTopology,
} from "../scripts/production-writer-drain.mjs";

const now = Date.parse("2026-10-07T12:00:00.000Z");

function topology(overrides = {}) {
  return {
    schemaVersion: 1,
    contract: PRODUCTION_WRITER_TOPOLOGY_CONTRACT,
    ready: true,
    blockers: [],
    observedAt: new Date(now).toISOString(),
    app: { name: "bodycast-app-prod", state: "absent", restartPolicy: null },
    database: { name: "bodycast-db-prod", state: "running", health: "healthy", publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
    backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-db-prod"] },
    caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
    routeFile: { verified: true, maintenanceResponse: true, containsReverseProxy: false, sha256: "a".repeat(64) },
    ...overrides,
  };
}

function report(overrides = {}) {
  return {
    writerDrain: {
      schemaVersion: 1,
      observerPid: 123,
      observerApplicationName: "bodycast-production-preflight",
      observedAt: new Date(now).toISOString(),
      identityPolicy: "no-other-client-backends",
      activeClientBackends: [],
      topology: topology(),
      ...overrides,
    },
  };
}

describe("production writer drain and topology gate", () => {
  it("accepts only the captured prior app while detached from PostgreSQL under verified maintenance", () => {
    const isolated = topology({
      contract: PRODUCTION_ISOLATED_APP_TOPOLOGY_CONTRACT,
      app: { name: "bodycast-app-prod", containerId: "b".repeat(64), imageId: `sha256:${"c".repeat(64)}`,
        state: "running-isolated", restartPolicy: "unless-stopped", releaseSha: "d".repeat(40),
        health: "unhealthy", preMaintenanceHealth: "healthy", databaseNetworkAttached: false },
      postgresActivity: { otherClientBackendCount: 0 },
      routeFile: { verified: true, servingResponse: false, maintenanceResponse: true, containsReverseProxy: false, sha256: "e".repeat(64) },
    });
    expect(evaluateProductionWriterTopology(isolated).ready).toBe(true);
    expect(evaluateProductionWriterDrain(report({ topology: isolated })).ready).toBe(true);
    expect(evaluateProductionWriterTopology({ ...isolated, app: { ...isolated.app, databaseNetworkAttached: true } }).ready).toBe(false);
    expect(evaluateProductionWriterTopology({ ...isolated, postgresActivity: { otherClientBackendCount: 1 } }).ready).toBe(false);
    expect(evaluateProductionWriterTopology({ ...isolated, app: { ...isolated.app, state: "exited" } }).ready).toBe(false);
  });

  it("allows only the explicitly identified preflight connection after the old app container is removed", () => {
    const evaluated = evaluateProductionWriterDrain(report());
    expect(evaluated.ready).toBe(true);
    expect(evaluated.activeClientBackendCount).toBe(0);
    expect(evaluated.checks.every((entry) => entry.passed)).toBe(true);
    expect(assertFreshWriterDrain(report(), { now })).toMatchObject({ ready: true, ageMs: 0, topologyAgeMs: 0 });
    expect(evaluateProductionWriterTopology({
      ...topology(),
      app: { name: "bodycast-app-prod", state: "exited", restartPolicy: "no" },
    }).ready).toBe(false);
  });

  it("blocks an active old writer and unknown or proxied client identity", () => {
    const activeWriter = report({ activeClientBackends: [
      { present: true, pid: 700, applicationName: "PII_CANARY_USER_APP", clientAddress: "PII_CANARY_ADDRESS", backendType: "client backend", state: "active" },
    ] });
    expect(evaluateProductionWriterDrain(activeWriter).blockers.join(" ")).toContain("found 1 other client backend(s)");
    const activeEvaluation = evaluateProductionWriterDrain(activeWriter);
    expect(activeEvaluation.checks.find((entry) => entry.id === "zero-other-client-backends").passed).toBe(false);
    expect(JSON.stringify(activeEvaluation)).not.toContain("PII_CANARY_USER_APP");
    expect(JSON.stringify(activeEvaluation)).not.toContain("PII_CANARY_ADDRESS");

    const unknownClient = report({ activeClientBackends: [
      { present: true, pid: 701, applicationName: null, clientAddress: null, backendType: "client backend", state: "idle" },
    ] });
    expect(evaluateProductionWriterDrain(unknownClient).ready).toBe(false);
    const unknownEvaluation = evaluateProductionWriterDrain(unknownClient);
    expect(unknownEvaluation.ready).toBe(false);
    expect(JSON.stringify(unknownEvaluation)).not.toContain("unknown application");
    expect(JSON.stringify(unknownEvaluation)).not.toContain("<local-or-proxied identity>");
  });

  it("fails closed when Docker publication or network membership makes client identity ambiguous", () => {
    const published = evaluateProductionWriterTopology({
      observedAt: new Date(now).toISOString(),
      app: { name: "bodycast-app-prod", state: "absent", restartPolicy: null },
      database: { name: "bodycast-db-prod", state: "running", health: "healthy", publishedPostgresPort: true, networks: ["bodycast-backend-prod"] },
      backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-db-prod"] },
      caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
      routeFile: { verified: true, maintenanceResponse: true, containsReverseProxy: false, sha256: "a".repeat(64) },
    });
    expect(published.ready).toBe(false);
    expect(published.blockers.join(" ")).toContain("published outside the internal Docker network");

    const unknownNetworkClient = evaluateProductionWriterTopology({
      observedAt: new Date(now).toISOString(),
      app: { name: "bodycast-app-prod", state: "absent", restartPolicy: null },
      database: { name: "bodycast-db-prod", state: "running", health: "healthy", publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
      backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-db-prod", "unknown-proxy"] },
      caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
      routeFile: { verified: true, maintenanceResponse: true, containsReverseProxy: false, sha256: "a".repeat(64) },
    });
    expect(unknownNetworkClient.ready).toBe(false);
    expect(unknownNetworkClient.blockers.join(" ")).toContain("unknown or unapproved client container");
  });

  it("rejects a writer that reconnects between signed preflight and final guard", () => {
    const signedPreflight = report();
    const finalGuard = report({
      observedAt: new Date(now + 1_000).toISOString(),
      activeClientBackends: [{ present: true, pid: 702, applicationName: "PII_CANARY_RECONNECTED", clientAddress: null, backendType: "client backend" }],
      topology: topology({ observedAt: new Date(now + 1_000).toISOString() }),
    });
    expect(evaluateProductionWriterDrain(signedPreflight).ready).toBe(true);
    expect(canonicalSha256(signedPreflight.writerDrain)).not.toBe(canonicalSha256(finalGuard.writerDrain));
    expect(evaluateProductionWriterDrain(finalGuard).ready).toBe(false);
    expect(() => assertFreshWriterDrain(finalGuard, { now: now + 1_000 })).toThrow('"id":"zero-other-client-backends","passed":false');
    expect(() => assertFreshWriterDrain(finalGuard, { now: now + 1_000 })).toThrow(/checks=/);
    try {
      assertFreshWriterDrain(finalGuard, { now: now + 1_000 });
    } catch (error) {
      expect(error.safeCheckIds).toEqual(["zero-other-client-backends"]);
      expect(error.message).not.toContain("PII_CANARY_RECONNECTED");
      expect(error.message).not.toContain("applicationName");
      expect(error.message).not.toContain("clientAddress");
    }
  });

  it("rejects stale, future, and unapproved observer evidence", () => {
    expect(() => assertFreshWriterDrain(report({ observedAt: new Date(now - 31_000).toISOString() }), { now })).toThrow("stale or from the future");
    expect(() => assertFreshWriterDrain(report({ observedAt: new Date(now + 61_000).toISOString() }), { now })).toThrow("stale or from the future");
    expect(evaluateProductionWriterDrain(report({ observerApplicationName: "psql" })).ready).toBe(false);
  });

  it("admits only a fresh, fixed pre-maintenance topology while the known old app is still healthy", () => {
    const preMaintenance = report({
      activeClientBackends: [{ present: true }],
      topology: {
        schemaVersion: 1,
        contract: PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT,
        ready: true,
        blockers: [],
        observedAt: new Date(now).toISOString(),
        app: { name: "bodycast-app-prod", containerId: "a".repeat(64), imageId: `sha256:${"b".repeat(64)}`,
          state: "running", health: "healthy", restartPolicy: "unless-stopped", releaseSha: "c".repeat(40), role: "owner" },
        database: { name: "bodycast-db-prod", containerId: "d".repeat(64), state: "running", health: "healthy",
          publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
        backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-app-prod", "bodycast-db-prod"] },
        caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
        routeFile: { verified: true, servingResponse: true, maintenanceResponse: false, containsReverseProxy: true, sha256: "e".repeat(64) },
      },
    });
    expect(evaluateProductionPreMaintenanceTopology(preMaintenance.writerDrain.topology).ready).toBe(true);
    expect(evaluateProductionPreMaintenanceReadiness(preMaintenance, { now }).ready).toBe(true);

    const candidateAppSlot = structuredClone(preMaintenance);
    candidateAppSlot.writerDrain.topology.app.name = "bodycast-app-candidate";
    candidateAppSlot.writerDrain.topology.app.role = "web";
    candidateAppSlot.writerDrain.topology.backendNetwork.containers = ["bodycast-app-candidate", "bodycast-db-prod"];
    expect(evaluateProductionPreMaintenanceReadiness(candidateAppSlot, { now }).ready).toBe(false);

    const candidateWithWorker = structuredClone(candidateAppSlot);
    candidateWithWorker.writerDrain.topology.worker = {
      name: "bodycast-app-worker-prod",
      containerId: "f".repeat(64),
      imageId: candidateAppSlot.writerDrain.topology.app.imageId,
      releaseSha: candidateAppSlot.writerDrain.topology.app.releaseSha,
      role: "owner",
      state: "running",
      health: "healthy",
      restartPolicy: "unless-stopped",
      databaseNetworkAttached: true,
    };
    candidateWithWorker.writerDrain.topology.backendNetwork.containers = [
      "bodycast-app-candidate", "bodycast-app-worker-prod", "bodycast-db-prod",
    ];
    expect(evaluateProductionPreMaintenanceReadiness(candidateWithWorker, { now }).ready).toBe(true);

    const mismatchedWorker = structuredClone(candidateWithWorker);
    mismatchedWorker.writerDrain.topology.worker.releaseSha = "9".repeat(40);
    expect(evaluateProductionPreMaintenanceReadiness(mismatchedWorker, { now }).ready).toBe(false);

    const wrongImageWorker = structuredClone(candidateWithWorker);
    wrongImageWorker.writerDrain.topology.worker.imageId = `sha256:${"9".repeat(64)}`;
    expect(evaluateProductionPreMaintenanceReadiness(wrongImageWorker, { now }).ready).toBe(false);

    const nonOwnerWorker = structuredClone(candidateWithWorker);
    nonOwnerWorker.writerDrain.topology.worker.role = "web";
    expect(evaluateProductionPreMaintenanceReadiness(nonOwnerWorker, { now }).ready).toBe(false);

    const unhealthyWorker = structuredClone(candidateWithWorker);
    unhealthyWorker.writerDrain.topology.worker.health = "unhealthy";
    expect(evaluateProductionPreMaintenanceReadiness(unhealthyWorker, { now }).ready).toBe(false);

    const workerWithoutIdentity = structuredClone(candidateWithWorker);
    workerWithoutIdentity.writerDrain.topology.worker.containerId = null;
    expect(evaluateProductionPreMaintenanceReadiness(workerWithoutIdentity, { now }).ready).toBe(false);

    const unknownPlusWorker = structuredClone(candidateWithWorker);
    unknownPlusWorker.writerDrain.topology.backendNetwork.containers.push("unreviewed-client");
    expect(evaluateProductionPreMaintenanceReadiness(unknownPlusWorker, { now }).ready).toBe(false);

    const stoppedDetachedWorker = structuredClone(candidateAppSlot);
    stoppedDetachedWorker.writerDrain.topology.worker = {
      name: "bodycast-app-worker-prod",
      containerId: "f".repeat(64),
      imageId: candidateAppSlot.writerDrain.topology.app.imageId,
      releaseSha: candidateAppSlot.writerDrain.topology.app.releaseSha,
      role: "owner",
      state: "exited",
      health: "none",
      restartPolicy: "no",
      databaseNetworkAttached: false,
    };
    stoppedDetachedWorker.writerDrain.topology.routeFile = {
      verified: true, servingResponse: false, maintenanceResponse: true, containsReverseProxy: false, sha256: "e".repeat(64),
    };
    expect(evaluateProductionPreMaintenanceReadiness(stoppedDetachedWorker, { now }).ready).toBe(true);

    const stoppedWithRestartPending = structuredClone(stoppedDetachedWorker);
    stoppedWithRestartPending.writerDrain.topology.worker.restartPolicy = "unless-stopped";
    expect(evaluateProductionPreMaintenanceReadiness(stoppedWithRestartPending, { now }).ready).toBe(true);

    const ownerWithStoppedWorker = structuredClone(stoppedWithRestartPending);
    ownerWithStoppedWorker.writerDrain.topology.app.name = "bodycast-app-prod";
    ownerWithStoppedWorker.writerDrain.topology.app.role = "owner";
    ownerWithStoppedWorker.writerDrain.topology.backendNetwork.containers = [
      "bodycast-app-prod", "bodycast-app-worker-prod", "bodycast-db-prod",
    ];
    ownerWithStoppedWorker.writerDrain.topology.worker.databaseNetworkAttached = true;
    expect(evaluateProductionPreMaintenanceReadiness(ownerWithStoppedWorker, { now }).ready).toBe(true);

    const runningWithRestartDisabled = structuredClone(candidateWithWorker);
    runningWithRestartDisabled.writerDrain.topology.routeFile = stoppedDetachedWorker.writerDrain.topology.routeFile;
    runningWithRestartDisabled.writerDrain.topology.worker.restartPolicy = "no";
    expect(evaluateProductionPreMaintenanceReadiness(runningWithRestartDisabled, { now }).ready).toBe(true);
    runningWithRestartDisabled.writerDrain.topology.routeFile = candidateWithWorker.writerDrain.topology.routeFile;
    expect(evaluateProductionPreMaintenanceReadiness(runningWithRestartDisabled, { now }).ready).toBe(false);

    const stoppedAttachedWorker = structuredClone(stoppedDetachedWorker);
    stoppedAttachedWorker.writerDrain.topology.worker.databaseNetworkAttached = true;
    stoppedAttachedWorker.writerDrain.topology.backendNetwork.containers.push("bodycast-app-worker-prod");
    expect(evaluateProductionPreMaintenanceReadiness(stoppedAttachedWorker, { now }).ready).toBe(true);

    const stoppedAttachedWorkerMissingFromInventory = structuredClone(stoppedAttachedWorker);
    stoppedAttachedWorkerMissingFromInventory.writerDrain.topology.backendNetwork.containers = [
      "bodycast-app-candidate", "bodycast-db-prod",
    ];
    expect(evaluateProductionPreMaintenanceReadiness(stoppedAttachedWorkerMissingFromInventory, { now }).ready).toBe(false);

    const stoppedDetachedWorkerWhileServing = structuredClone(stoppedDetachedWorker);
    stoppedDetachedWorkerWhileServing.writerDrain.topology.routeFile = {
      verified: true, servingResponse: true, maintenanceResponse: false, containsReverseProxy: true, sha256: "e".repeat(64),
    };
    expect(evaluateProductionPreMaintenanceReadiness(stoppedDetachedWorkerWhileServing, { now }).ready).toBe(false);

    const unknownClient = structuredClone(preMaintenance);
    unknownClient.writerDrain.topology.backendNetwork.containers.push("unknown-worker");
    expect(evaluateProductionPreMaintenanceReadiness(unknownClient, { now }).ready).toBe(false);

    const absentAppWithBackend = structuredClone(preMaintenance);
    absentAppWithBackend.writerDrain.topology.app = { name: "bodycast-app-prod", containerId: null, imageId: null,
      state: "absent", health: null, restartPolicy: null, releaseSha: null };
    absentAppWithBackend.writerDrain.topology.backendNetwork.containers = ["bodycast-db-prod"];
    absentAppWithBackend.writerDrain.topology.routeFile = { verified: true, servingResponse: false,
      maintenanceResponse: true, containsReverseProxy: false, sha256: "e".repeat(64) };
    expect(evaluateProductionPreMaintenanceReadiness(absentAppWithBackend, { now }).ready).toBe(false);

    const unknownAbsentAppSlot = structuredClone(absentAppWithBackend);
    unknownAbsentAppSlot.writerDrain.topology.app.name = "bodycast-app-unreviewed";
    unknownAbsentAppSlot.writerDrain.topology.backendNetwork.containers = ["bodycast-db-prod"];
    expect(evaluateProductionPreMaintenanceReadiness(unknownAbsentAppSlot, { now }).ready).toBe(false);

    const stale = structuredClone(preMaintenance);
    stale.writerDrain.observedAt = new Date(now - 31_000).toISOString();
    expect(evaluateProductionPreMaintenanceReadiness(stale, { now }).blockers.join(" ")).toContain("database snapshot is stale");

    const staleTopology = structuredClone(preMaintenance);
    staleTopology.writerDrain.topology.observedAt = new Date(now - 31_000).toISOString();
    expect(evaluateProductionPreMaintenanceReadiness(staleTopology, { now }).blockers.join(" ")).toContain("topology snapshot is stale");
  });
});


describe("pre-maintenance attached non-serving slot", () => {
  const serving = { name: "bodycast-app-candidate", containerId: "a".repeat(64), imageId: `sha256:${"b".repeat(64)}`,
    releaseSha: "c".repeat(40), state: "running", health: "healthy", restartPolicy: "unless-stopped", role: "web" };
  const prior = { ...serving, name: "bodycast-app-prod", databaseNetworkAttached: true };
  const sample = () => ({ schemaVersion: 1, contract: PRODUCTION_PRE_MAINTENANCE_TOPOLOGY_CONTRACT,
    ready: true, blockers: [], observedAt: new Date(now).toISOString(), app: { ...serving }, priorApp: { ...prior },
    worker: { ...serving, name: "bodycast-app-worker-prod", role: "owner", databaseNetworkAttached: true },
    database: { name: "bodycast-db-prod", containerId: "d".repeat(64), state: "running", health: "healthy",
      publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
    backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-app-candidate", "bodycast-app-prod", "bodycast-app-worker-prod", "bodycast-db-prod"] },
    caddy: { name: "gymbeam-caddy", state: "running", configValidated: true },
    routeFile: { verified: true, servingResponse: true, maintenanceResponse: false, containsReverseProxy: true, sha256: "e".repeat(64) } });
  it("accepts only the healthy, identified other slot behind a verified serving route", () => {
    expect(evaluateProductionPreMaintenanceTopology(sample()).ready).toBe(true);
    for (const change of [
      (x) => { x.priorApp.name = x.app.name; },
      (x) => { x.priorApp.health = "unhealthy"; },
      (x) => { x.priorApp.restartPolicy = "no"; },
      (x) => { x.priorApp.releaseSha = "unknown"; },
      (x) => { x.routeFile.verified = false; },
      (x) => { x.priorApp.databaseNetworkAttached = false; },
    ]) {
      const x = sample(); change(x);
      expect(evaluateProductionPreMaintenanceTopology(x).ready).toBe(false);
    }
    const unknown = sample(); unknown.backendNetwork.containers.push("unknown-client");
    expect(evaluateProductionPreMaintenanceTopology(unknown).blockers).toContain("The PostgreSQL network contains an unknown or unapproved client container.");
  });
  it("still rejects an attached app in the isolated maintenance contract", () => {
    const isolated = topology({ contract: PRODUCTION_ISOLATED_APP_TOPOLOGY_CONTRACT,
      app: { ...prior, state: "running-isolated", preMaintenanceHealth: "healthy" },
      backendNetwork: { name: "bodycast-backend-prod", containers: ["bodycast-db-prod", prior.name] },
      routeFile: { verified: true, servingResponse: false, maintenanceResponse: true, containsReverseProxy: false, sha256: "e".repeat(64) },
      postgresActivity: { otherClientBackendCount: 0 } });
    expect(evaluateProductionWriterTopology(isolated).ready).toBe(false);
    expect(evaluateProductionWriterTopology(isolated).checks.find((x) => x.id === "old-app-isolated").passed).toBe(false);
  });
});
