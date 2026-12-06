import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parsePreviousAppProvenance, validatePreviousAppProvenance } from "./production-previous-app-provenance.mjs";
import {
  matchesPreDdlCaptureMarkerWitness,
  parseSchemaDeployMarker,
  validateSchemaDeployHandoffMarker,
} from "./production-schema-deploy-handoff.mjs";

const SHA = /^[a-f0-9]{40}$/;
const SAFE_MANIFESTS = new Set(["training-session-context-v1"]);
const SAFE_STATES = new Set(["schema-applied", "app-ready"]);

function safeReadRegularFile(filePath, maxBytes = 4096) {
  const stat = lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > maxBytes) return null;
  return readFileSync(filePath, "utf8");
}

function compareProvenance(backup, current) {
  return ["manifestId", "workflowRunId", "workflowRunAttempt", "authorizationId", "lineageDigest", "spawnState"]
    .every((key) => backup[key] === current[key]);
}

export function summarizeProductionReleaseMarkers({ gitDirectory, markerDirectory }) {
  const unavailable = {
    release_marker_diagnostic_status: "unavailable",
    release_marker_version: "unavailable",
    release_marker_manifest: "unavailable",
    release_marker_state: "unavailable",
    release_marker_schema_origin_sha: "unavailable",
    release_marker_deploy_sha: "unavailable",
    release_marker_compatibility_digest_valid: "unavailable",
    pre_ddl_capture_status: "unavailable",
    pre_ddl_capture_target_sha: "unavailable",
    release_marker_backup_count: "unavailable",
    release_marker_backup_capture_sha_matches: "unavailable",
    release_marker_backup_provenance_matches: "unavailable",
    release_marker_backup_source_digest_matches: "unavailable",
    release_marker_backup_lineage_matches: "unavailable",
    release_marker_backup_full_witness_matches: "unavailable",
    release_marker_capture_backup_manifest_matches: "unavailable",
    release_marker_capture_backup_state_matches: "unavailable",
    release_marker_capture_backup_provenance_matches: "unavailable",
    release_marker_capture_backup_source_digest_matches: "unavailable",
    release_marker_capture_backup_lineage_matches: "unavailable",
    release_marker_capture_source_chain_matches: "unavailable",
  };
  try {
    if (typeof gitDirectory !== "string" || !path.isAbsolute(gitDirectory)
      || typeof markerDirectory !== "string" || !path.isAbsolute(markerDirectory)) return unavailable;
    const markerDirectoryStat = lstatSync(markerDirectory);
    if (!markerDirectoryStat.isDirectory() || markerDirectoryStat.isSymbolicLink()) return unavailable;
    const markerPath = path.join(markerDirectory, "marker");
    const currentText = safeReadRegularFile(markerPath);
    const currentParsed = parseSchemaDeployMarker(currentText);
    const current = currentParsed.marker;
    const capturePath = path.join(gitDirectory, "bodycast-production-pre-ddl-release");
    let capture;
    try {
      const captureText = safeReadRegularFile(capturePath);
      capture = parsePreviousAppProvenance(captureText);
      validatePreviousAppProvenance(capture);
    } catch {
      capture = null;
    }
    const backupPrefix = `${markerPath}.blue-green-backup.`;
    const backupNames = readdirSync(markerDirectory).filter((name) => name.startsWith(path.basename(backupPrefix)));
    if (backupNames.length > 256) return unavailable;

    let captureShaMatches = 0;
    let provenanceMatches = 0;
    let sourceDigestMatches = 0;
    let lineageMatches = 0;
    let fullWitnessMatches = 0;
    let captureManifestMatches = 0;
    let captureStateMatches = 0;
    let captureProvenanceMatches = 0;
    let captureSourceDigestMatches = 0;
    let captureLineageMatches = 0;
    const parsedBackups = [];
    if (capture) {
      for (const name of backupNames) {
        const backupText = safeReadRegularFile(path.join(markerDirectory, name));
        if (backupText === null) continue;
        let backup;
        try {
          backup = parseSchemaDeployMarker(backupText).marker;
        } catch {
          continue;
        }
        parsedBackups.push({ text: backupText, digest: parseSchemaDeployMarker(backupText).digest, marker: backup });
        const backupSha = backup.schemaVersion === 3 ? backup.deploySha : backup.releaseSha;
        const captureShaMatch = backupSha === capture.targetSha;
        const manifestMatch = backup.manifestId === "training-session-context-v1"
          && current.manifestId === "training-session-context-v1";
        const stateMatch = ["schema-applied", "app-ready"].includes(backup.state)
          && ["schema-applied", "app-ready"].includes(current.state);
        const provenanceMatch = compareProvenance(backup, current);
        const sourceDigestMatch = current.schemaVersion === 3 && current.sourceMarkerDigest === parseSchemaDeployMarker(backupText).digest;
        const backupOrigin = backup.schemaVersion === 3 ? backup.migrationOriginSha : backup.releaseSha;
        const currentOrigin = current.schemaVersion === 3 ? current.migrationOriginSha : current.releaseSha;
        const lineageMatch = (current.schemaVersion === 3 && backup.schemaVersion === 2 && backup.releaseSha === currentOrigin)
          || (current.schemaVersion === 3 && backup.schemaVersion === 3 && backupOrigin === currentOrigin)
          || (current.schemaVersion === 2 && backup.schemaVersion === 2 && backup.releaseSha === currentOrigin);
        if (captureShaMatch) {
          captureShaMatches += 1;
          if (manifestMatch) captureManifestMatches += 1;
          if (stateMatch) captureStateMatches += 1;
          if (provenanceMatch) captureProvenanceMatches += 1;
          if (sourceDigestMatch) captureSourceDigestMatches += 1;
          if (lineageMatch) captureLineageMatches += 1;
        }
        if (provenanceMatch) provenanceMatches += 1;
        if (sourceDigestMatch) {
          sourceDigestMatches += 1;
        }
        if (lineageMatch) lineageMatches += 1;
        if (matchesPreDdlCaptureMarkerWitness(backupText, currentText, capture.targetSha)) fullWitnessMatches += 1;
      }
    }

    let captureSourceChainMatches = 0;
    if (capture && current.schemaVersion === 3 && /^[a-f0-9]{64}$/.test(current.compatibilityDigest)) {
      let currentMarkerAdmitted = false;
      try {
        validateSchemaDeployHandoffMarker(currentText);
        currentMarkerAdmitted = true;
      } catch {
        currentMarkerAdmitted = false;
      }
      for (const captureBackup of parsedBackups) {
        if (captureBackup.marker.schemaVersion === 3) {
          try {
            validateSchemaDeployHandoffMarker(captureBackup.text);
          } catch {
            continue;
          }
        }
        const captureBackupSha = captureBackup.marker.schemaVersion === 3
          ? captureBackup.marker.deploySha : captureBackup.marker.releaseSha;
        if (captureBackupSha !== capture.targetSha) continue;
        for (const sourceBackup of parsedBackups) {
          if (sourceBackup.digest === captureBackup.digest || current.sourceMarkerDigest !== sourceBackup.digest) continue;
          const sourceMarker = sourceBackup.marker;
          let sourceMarkerAdmitted = false;
          try {
            validateSchemaDeployHandoffMarker(sourceBackup.text);
            sourceMarkerAdmitted = true;
          } catch {
            sourceMarkerAdmitted = false;
          }
          const currentOrigin = current.migrationOriginSha;
          const sourceMatchesCurrent = currentMarkerAdmitted && sourceMarkerAdmitted
            && sourceMarker.schemaVersion === 3
            && compareProvenance(sourceMarker, current)
            && sourceMarker.manifestId === current.manifestId
            && ["schema-applied", "app-ready"].includes(sourceMarker.state)
            && ["schema-applied", "app-ready"].includes(current.state)
            && sourceMarker.migrationOriginSha === currentOrigin
            && /^[a-f0-9]{64}$/.test(sourceMarker.compatibilityDigest);
          if (sourceMatchesCurrent
            && matchesPreDdlCaptureMarkerWitness(captureBackup.text, sourceBackup.text, capture.targetSha)) {
            captureSourceChainMatches += 1;
          }
        }
      }
    }

    const currentReleaseSha = current.schemaVersion === 3 ? current.deploySha : current.releaseSha;
    const schemaOriginSha = current.schemaVersion === 3 ? current.migrationOriginSha : current.releaseSha;
    const values = {
      release_marker_diagnostic_status: "available",
      release_marker_version: String(current.schemaVersion),
      release_marker_manifest: SAFE_MANIFESTS.has(current.manifestId) ? current.manifestId : "unrecognized",
      release_marker_state: SAFE_STATES.has(current.state) ? current.state : "unrecognized",
      release_marker_schema_origin_sha: SHA.test(schemaOriginSha) ? schemaOriginSha : "invalid",
      release_marker_deploy_sha: SHA.test(currentReleaseSha) ? currentReleaseSha : "invalid",
      release_marker_compatibility_digest_valid: current.schemaVersion === 3
        ? (/^[a-f0-9]{64}$/.test(current.compatibilityDigest) ? "yes" : "no")
        : "not_applicable",
      pre_ddl_capture_status: capture ? "valid" : "missing_or_invalid",
      pre_ddl_capture_target_sha: capture && SHA.test(capture.targetSha) ? capture.targetSha : "unavailable",
      release_marker_backup_count: String(backupNames.length),
      release_marker_backup_capture_sha_matches: capture ? String(captureShaMatches) : "unavailable",
      release_marker_backup_provenance_matches: capture ? String(provenanceMatches) : "unavailable",
      release_marker_backup_source_digest_matches: capture && current.schemaVersion === 3 ? String(sourceDigestMatches) : "not_applicable",
      release_marker_backup_lineage_matches: capture ? String(lineageMatches) : "unavailable",
      release_marker_backup_full_witness_matches: capture ? String(fullWitnessMatches) : "unavailable",
      release_marker_capture_backup_manifest_matches: capture ? String(captureManifestMatches) : "unavailable",
      release_marker_capture_backup_state_matches: capture ? String(captureStateMatches) : "unavailable",
      release_marker_capture_backup_provenance_matches: capture ? String(captureProvenanceMatches) : "unavailable",
      release_marker_capture_backup_source_digest_matches: capture && current.schemaVersion === 3 ? String(captureSourceDigestMatches) : "not_applicable",
      release_marker_capture_backup_lineage_matches: capture ? String(captureLineageMatches) : "unavailable",
      release_marker_capture_source_chain_matches: capture ? String(captureSourceChainMatches) : "unavailable",
    };
    return values;
  } catch {
    return unavailable;
  }
}

function main() {
  try {
    const repositoryRoot = process.env.BODYCAST_DIAGNOSTIC_REPO_ROOT ?? process.cwd();
    const gitDirectory = execFileSync("git", ["-C", repositoryRoot, "rev-parse", "--absolute-git-dir"], {
      encoding: "utf8",
    }).trim();
    const markerDirectory = path.join(gitDirectory, "bodycast-production-release-marker");
    for (const [key, value] of Object.entries(summarizeProductionReleaseMarkers({ gitDirectory, markerDirectory }))) {
      if (!/^[a-z][a-z0-9_]*$/.test(key) || !/^[A-Za-z0-9._-]+$/.test(value)) throw new Error("Diagnostic output is malformed.");
      process.stdout.write(`${key}=${value}\n`);
    }
  } catch {
    process.stdout.write("release_marker_diagnostic_status=unavailable\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
