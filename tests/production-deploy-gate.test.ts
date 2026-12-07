import { describe, expect, it } from "vitest";
import {
  evaluateProductionDeployGate,
  isCurrentMainSha,
  type DeployGateInput,
} from "../scripts/ci/production-deploy-gate";

const tip = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const stale = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function manualGate(overrides: Partial<DeployGateInput> = {}) {
  return evaluateProductionDeployGate({
    eventName: "workflow_dispatch",
    repositoryFullName: "krustallik/body-model",
    mainTipSha: tip,
    candidateSha: tip,
    dispatchConfirm: "deploy",
    nonServingDeploy: false,
    ...overrides,
  });
}

describe("evaluateProductionDeployGate", () => {
  it("defaults ordinary exact-current-main dispatches to blue-green serving", () => {
    expect(manualGate()).toEqual({
      decision: "deploy",
      reason: "Owner-authorized blue-green serving is bound to the exact current main SHA and keeps the prior serving slot until candidate readiness and atomic route cutover.",
      candidateSha: tip,
      mode: "blue-green-serving",
    });
    expect(manualGate({ dispatchConfirm: "nope" })).toMatchObject({ decision: "block" });
    expect(manualGate({ nonServingDeploy: true })).toMatchObject({
      decision: "block",
      reason: "Non-serving is not an ordinary release mode; use the separately authorized migration/recovery path.",
    });
    expect(manualGate({ candidateSha: stale })).toMatchObject({ decision: "skip" });
  });

  it("allows recovered V4 serving only with its distinct confirmation and explicit serving mode", () => {
    expect(manualGate({ dispatchConfirm: "serve-after-current-v4-recovery", nonServingDeploy: false, recoveredV4Serve: true }))
      .toEqual({
        decision: "deploy",
        reason: "Owner-authorized recovered-V4 serving is bound to the exact current main SHA and requires the completed production recovery marker plus the atomic currentness fence.",
        candidateSha: tip,
        mode: "recovered-v4-serving",
      });
    expect(manualGate({ recoveredV4Serve: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "deploy", nonServingDeploy: false, recoveredV4Serve: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-after-current-v4-recovery", nonServingDeploy: true, recoveredV4Serve: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-after-current-v4-recovery", nonServingDeploy: false, recoveredV4Serve: true, candidateSha: stale }))
      .toMatchObject({ decision: "skip" });
  });

  it("allows migration-free serving only with its distinct owner confirmation and exact current-main SHA", () => {
    expect(manualGate({ dispatchConfirm: "serve-migration-free", nonServingDeploy: false, migrationFreeServing: true }))
      .toEqual({
        decision: "deploy",
        reason: "Owner-authorized migration-free serving is bound to the exact current main SHA and requires DB identity, schema preflight, healthy candidate readiness, and serving-route checks before route commit.",
        candidateSha: tip,
        mode: "migration-free-serving",
      });
    expect(manualGate({ migrationFreeServing: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "deploy", nonServingDeploy: false, migrationFreeServing: true }))
      .toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-migration-free", nonServingDeploy: true, migrationFreeServing: true }))
      .toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-migration-free", nonServingDeploy: false, migrationFreeServing: true,
      recoveredV4Serve: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-migration-free", nonServingDeploy: false, migrationFreeServing: true,
      candidateSha: stale })).toMatchObject({ decision: "skip" });
  });

  it("allows the applied online InBody expansion only through its explicit serving confirmation", () => {
    expect(manualGate({ dispatchConfirm: "serve-online-inbody-expansion", nonServingDeploy: false, onlineInbodyServing: true }))
      .toMatchObject({ decision: "deploy", candidateSha: tip, mode: "online-inbody-serving" });
    expect(manualGate({ onlineInbodyServing: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-online-inbody-expansion", onlineInbodyServing: true, nonServingDeploy: true }))
      .toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-online-inbody-expansion", onlineInbodyServing: true, migrationFreeServing: true }))
      .toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-online-inbody-expansion", onlineInbodyServing: true, candidateSha: stale }))
      .toMatchObject({ decision: "skip" });
  });

  it("allows serving an already staged schema-ready app only with its exact confirmation", () => {
    expect(manualGate({ dispatchConfirm: "serve-schema-ready", nonServingDeploy: false, schemaReadyServing: true }))
      .toEqual({
        decision: "deploy",
        reason: "Owner-authorized schema-ready recovery is bound to the exact current main SHA and requires the migration marker, database identity, schema compatibility, candidate readiness, and atomic route cutover.",
        candidateSha: tip,
        mode: "schema-ready-serving",
      });
    expect(manualGate({ schemaReadyServing: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "deploy", nonServingDeploy: false, schemaReadyServing: true }))
      .toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-schema-ready", nonServingDeploy: true, schemaReadyServing: true }))
      .toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-schema-ready", nonServingDeploy: false,
      schemaReadyServing: true, migrationFreeServing: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "serve-schema-ready", nonServingDeploy: false,
      schemaReadyServing: true, candidateSha: stale })).toMatchObject({ decision: "skip" });
  });

  it("allows a fresh empty install only with its distinct confirmation and explicit serving mode", () => {
    expect(manualGate({ dispatchConfirm: "initialize-empty-bodycast-db", nonServingDeploy: false, freshEmptyInstall: true }))
      .toEqual({
        decision: "deploy",
        reason: "Owner-authorized fresh empty-PostgreSQL installation is bound to exact current main and requires a read-only empty-host/schema preflight before DDL.",
        candidateSha: tip,
        mode: "fresh-empty-install",
      });
    expect(manualGate({ freshEmptyInstall: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "deploy", nonServingDeploy: false, freshEmptyInstall: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "initialize-empty-bodycast-db", nonServingDeploy: true, freshEmptyInstall: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "initialize-empty-bodycast-db", nonServingDeploy: false, freshEmptyInstall: true,
      recoveredV4Serve: true })).toMatchObject({ decision: "block" });
    expect(manualGate({ dispatchConfirm: "initialize-empty-bodycast-db", nonServingDeploy: false, freshEmptyInstall: true,
      candidateSha: stale })).toMatchObject({ decision: "skip" });
  });

  it("rejects foreign repositories, malformed SHAs, and unsupported events", () => {
    expect(manualGate({ repositoryFullName: "evil/body-model" })).toMatchObject({ decision: "block" });
    expect(manualGate({ candidateSha: "abc" })).toMatchObject({ decision: "block" });
    expect(manualGate({ eventName: "schedule" })).toMatchObject({ decision: "block" });
  });

  it("uses a strict full-SHA comparison", () => {
    expect(isCurrentMainSha(tip, tip)).toBe(true);
    expect(isCurrentMainSha(stale, tip)).toBe(false);
    expect(isCurrentMainSha("not-a-sha", tip)).toBe(false);
  });
});
