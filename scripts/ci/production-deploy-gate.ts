export type DeployGateInput = {
  eventName: string;
  repositoryFullName: string;
  mainTipSha: string;
  candidateSha: string;
  dispatchConfirm?: string | null;
  nonServingDeploy?: boolean;
  recoveredV4Serve?: boolean;
  migrationFreeServing?: boolean;
  schemaReadyServing?: boolean;
  freshEmptyInstall?: boolean;
};

export type DeployGateResult = {
  decision: "deploy" | "block" | "skip";
  reason: string;
  candidateSha: string | null;
  mode?: "non-serving" | "recovered-v4-serving" | "migration-free-serving" | "schema-ready-serving" | "fresh-empty-install";
};

const FULL_SHA = /^[0-9a-f]{40}$/;
const REPOSITORY = "krustallik/body-model";

/** Compare a candidate against a freshly observed canonical refs/heads/main commit. */
export function isCurrentMainSha(candidateSha: string, observedMainSha: string): boolean {
  return FULL_SHA.test(candidateSha) && FULL_SHA.test(observedMainSha) && candidateSha === observedMainSha;
}

/**
 * Manual deployment supports non-serving schema cutover and the owner-confirmed
 * recovered-V4, migration-free, staged schema-ready, and fresh-empty-install modes.
 */
export function evaluateProductionDeployGate(input: DeployGateInput): DeployGateResult {
  if (input.repositoryFullName !== REPOSITORY) {
    return { decision: "block", reason: "Production deployment is allowed only from the canonical BodyCast repository.", candidateSha: null };
  }

  if (input.eventName === "workflow_dispatch") {
    const recoveredV4Serve = input.recoveredV4Serve === true;
    const migrationFreeServing = input.migrationFreeServing === true;
    const schemaReadyServing = input.schemaReadyServing === true;
    const freshEmptyInstall = input.freshEmptyInstall === true;
    if ([recoveredV4Serve, migrationFreeServing, schemaReadyServing, freshEmptyInstall].filter(Boolean).length > 1) {
      return { decision: "block", reason: "Serving release paths are mutually exclusive.", candidateSha: null };
    }
    if (freshEmptyInstall) {
      if (input.dispatchConfirm !== "initialize-empty-bodycast-db") {
        return { decision: "block", reason: "Fresh empty-PostgreSQL installation requires its distinct owner confirmation.", candidateSha: null };
      }
      if (input.nonServingDeploy !== false) {
        return { decision: "block", reason: "Fresh empty-PostgreSQL installation must explicitly select serving mode.", candidateSha: null };
      }
    } else if (schemaReadyServing) {
      if (input.dispatchConfirm !== "serve-schema-ready") {
        return { decision: "block", reason: "Serving a staged schema-ready app requires its distinct owner confirmation.", candidateSha: null };
      }
      if (input.nonServingDeploy !== false) {
        return { decision: "block", reason: "Schema-ready serving must explicitly select serving mode.", candidateSha: null };
      }
    } else if (migrationFreeServing) {
      if (input.dispatchConfirm !== "serve-migration-free") {
        return { decision: "block", reason: "Migration-free serving requires its distinct owner confirmation.", candidateSha: null };
      }
      if (input.nonServingDeploy !== false) {
        return { decision: "block", reason: "Migration-free serving must explicitly select serving mode.", candidateSha: null };
      }
    } else if (recoveredV4Serve) {
      if (input.dispatchConfirm !== "serve-after-current-v4-recovery") {
        return { decision: "block", reason: "Recovered-V4 serving requires its distinct confirmation.", candidateSha: null };
      }
      if (input.nonServingDeploy !== false) {
        return { decision: "block", reason: "Recovered-V4 serving must explicitly select serving mode.", candidateSha: null };
      }
    } else if (input.dispatchConfirm !== "deploy") {
      return { decision: "block", reason: "Manual deploy requires confirm_production_deploy=deploy.", candidateSha: null };
    }
    if (!recoveredV4Serve && !migrationFreeServing && !schemaReadyServing && !freshEmptyInstall && input.nonServingDeploy !== true) {
      return { decision: "block", reason: "Manual deploy is reserved for the owner-authorized non-serving schema-cutover path.", candidateSha: null };
    }
    if (!FULL_SHA.test(input.candidateSha)) {
      return { decision: "block", reason: "Manual deploy requires a full 40-character candidate SHA.", candidateSha: null };
    }
    if (!isCurrentMainSha(input.candidateSha, input.mainTipSha)) {
      return { decision: "skip", reason: `Candidate ${input.candidateSha} is not current canonical main tip ${input.mainTipSha}.`, candidateSha: input.candidateSha };
    }
    return {
      decision: "deploy",
      reason: freshEmptyInstall
          ? "Owner-authorized fresh empty-PostgreSQL installation is bound to exact current main and requires a read-only empty-host/schema preflight before DDL."
        : migrationFreeServing
          ? "Owner-authorized migration-free serving is bound to the exact current main SHA and requires DB identity, schema preflight, healthy candidate readiness, and serving-route checks before route commit."
        : recoveredV4Serve
          ? "Owner-authorized recovered-V4 serving is bound to the exact current main SHA and requires the completed production recovery marker plus the atomic currentness fence."
          : schemaReadyServing
            ? "Owner-authorized serving is bound to the exact current main SHA and requires the staged app-ready schema marker, exact database identity, and application readiness."
        : "Owner-authorized non-serving deploy is bound to the exact current main SHA.",
      candidateSha: input.candidateSha,
      mode: freshEmptyInstall ? "fresh-empty-install"
        : migrationFreeServing ? "migration-free-serving"
        : schemaReadyServing ? "schema-ready-serving"
        : recoveredV4Serve ? "recovered-v4-serving" : "non-serving",
    };
  }

  return { decision: "block", reason: "Production deployment requires an owner-authorized manual dispatch.", candidateSha: null };
}
