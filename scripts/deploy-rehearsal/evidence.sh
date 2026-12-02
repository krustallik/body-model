finalize_rehearsal_evidence() {
signout_status="$(curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" --cookie-jar "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data '{}' "https://localhost:$https_port/api/auth/sign-out")"
[[ "$signout_status" == 200 ]] || fail "synthetic Auth sign-out failed with HTTP $signout_status"
printf 'sign-out\t200\taccepted\n' >> "$auth_log"
assert_auth_session after-sign-out absent

touch "$probe_stop" "$writer_stop" "$telemetry_stop" "$disk_budget_stop"
wait "$probe_pid" || fail "continuous HTTP probe stopped unexpectedly"
probe_pid=""
wait "$writer_pid" || fail "concurrent-write capture stopped unexpectedly"
writer_pid=""
wait "$telemetry_pid" || fail "runtime resource/DB telemetry stopped unexpectedly: $(<"$telemetry_failed")"
telemetry_pid=""
wait "$disk_budget_pid" || fail "isolated rehearsal exceeded its shared-filesystem disk budget: $(<"$telemetry_failed")"
disk_budget_pid=""
[[ ! -e "$writer_failed" ]] || fail "synthetic concurrent writer failed"
[[ ! -e "$telemetry_failed" ]] || fail "runtime resource/DB telemetry failed: $(<"$telemetry_failed")"
write_summary="$(docker compose -f docker-compose.prod.yml exec -T db sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
    "SELECT count(*) FROM \"HealthCheck\""')"
docker compose -f docker-compose.prod.yml exec -T db sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT id, \"createdAt\"::text FROM \"HealthCheck\" ORDER BY id"' \
  > "$REHEARSAL_ROOT/healthcheck-ledger.tsv"
write_digest="$(sha256sum "$REHEARSAL_ROOT/healthcheck-ledger.tsv" | awk '{print $1}')"
[[ "$write_summary" =~ ^[0-9]+$ && "$write_summary" -gt 0 \
  && "$write_digest" =~ ^[a-f0-9]{64}$ ]] || fail "concurrent-write ledger is empty or could not be fingerprinted"

probe_digest="$(sha256sum "$probe_log" | awk '{print $1}')"
write_log_digest="$(sha256sum "$writer_log" | awk '{print $1}')"
}
validate_worker_handoff_evidence() {
python3 - "$probe_log" "$writer_log" "$phase_log" "$REHEARSAL_ROOT/healthcheck-ledger.tsv" "$telemetry_log" "$auth_log" "$worker_handoff_log" "$REHEARSAL_ROOT/summary.json" "$DEPLOY_SHA" "$BASE_SHA" <<'PY'
import hashlib
import json
import os
import sys

probe_path, write_path, phase_path, ledger_path, telemetry_path, auth_path, worker_path, summary_path, candidate_sha, base_sha = sys.argv[1:]
probes = [json.loads(line) for line in open(probe_path, encoding="utf-8") if line.strip()]
timestamps = [row.get("observed_at_epoch_ms") for row in probes]
if (not probes or any(row.get("status") != "200" for row in probes)
        or any(not isinstance(value, int) or isinstance(value, bool) for value in timestamps)
        or any(right <= left for left, right in zip(timestamps, timestamps[1:]))
        or max((right - left for left, right in zip(timestamps, timestamps[1:])), default=0) > 10000):
    raise SystemExit("Worker scenario HTTPS availability evidence is incomplete.")
writes = [json.loads(line)["committed_at_epoch_ms"] for line in open(write_path, encoding="utf-8") if line.strip()]
ledger = [line for line in open(ledger_path, encoding="utf-8") if line.strip()]
windows = [line.rstrip("\n").split("\t") for line in open(phase_path, encoding="utf-8") if line.strip()]
if ([row[0] for row in windows] != ["blue-to-green", "green-to-blue"] or not writes or len(writes) != len(ledger)
        or any(not any(int(row[1]) <= value <= int(row[2]) for value in writes) for row in windows)):
    raise SystemExit("Worker scenario rotations lack persisted writes in both phase windows.")
telemetry = [json.loads(line) for line in open(telemetry_path, encoding="utf-8") if line.strip()]
if not telemetry:
    raise SystemExit("Worker scenario runtime telemetry is missing.")
auth = [line.rstrip("\n").split("\t") for line in open(auth_path, encoding="utf-8") if line.strip()]
expected_auth = [["callback", "200", "session-created"], ["baseline", "200", "user-match"],
                 ["password-setup", "200", "completed"], ["login", "200", "user-match"],
                 ["blue-to-green", "200", "user-match"], ["green-to-blue", "200", "user-match"],
                 ["sign-out", "200", "accepted"], ["after-sign-out", "200", "null-session"]]
if auth != expected_auth:
    raise SystemExit("Worker scenario Auth/session continuity evidence is incomplete.")
worker = [line.rstrip("\n").split("\t") for line in open(worker_path, encoding="utf-8") if line.strip()]
if (len(worker) != 6 or len(worker[0]) != 7 or len(worker[-1]) != 13
        or worker[0][0] != "prepared" or worker[-1][0] != "completed"
        or worker[0][1] != worker[-1][1]
        or worker[0][5] != f"{worker[-1][2]}|0|t|t|{worker[-1][3]}|0|t|t"
        or worker[0][6] != candidate_sha or worker[-1][4] != candidate_sha
        or worker[-1][5] != "healthy" or worker[-1][6] != worker[-1][2]
        or worker[-1][9] != worker[-1][3] or worker[-1][7:9] != ["t", "t"]
        or worker[-1][10:12] != ["t", "t"] or worker[-1][12] != "1|1|1"):
    raise SystemExit("Candidate worker did not complete both queued generations with durable source writes.")
expected_events = [["event", "health-started", worker[0][5].split("|")[0]],
                   ["event", "health-completed", worker[0][5].split("|")[0]],
                   ["event", "training-started", worker[0][5].split("|")[4]],
                   ["event", "training-completed", worker[0][5].split("|")[4]]]
if any(len(row) != 4 or row[:3] != expected or not row[3].isdigit() or int(row[3]) < 1
       for row, expected in zip(worker[1:-1], expected_events)):
    raise SystemExit("Candidate worker logs do not prove both queue generations started and completed.")
if worker[1][3] != worker[2][3] or worker[3][3] != worker[4][3]:
    raise SystemExit("Candidate worker start and completion do not belong to the same attempts.")
files = [probe_path, write_path, phase_path, ledger_path, telemetry_path, auth_path, worker_path]
summary = {"candidateSha": candidate_sha, "baseSha": base_sha, "scenario": "worker-handoff",
           "probeCount": len(probes), "probeMaxGapMs": max((b-a for a,b in zip(timestamps,timestamps[1:])), default=0),
           "syntheticWriteCount": len(writes), "windows": [row[0] for row in windows],
           "authSessionPhases": [row[0] for row in auth],
           "workerHandoff": {"profileId": int(worker[-1][1]), "healthGeneration": int(worker[-1][2]),
                             "trainingGeneration": int(worker[-1][3]), "workerSha": worker[-1][4],
                             "persistedSources": worker[-1][12]},
           "telemetrySamples": len(telemetry),
           "evidenceSha256": {os.path.basename(path): hashlib.sha256(open(path, "rb").read()).hexdigest() for path in files}}
with open(summary_path, "w", encoding="utf-8") as output:
    json.dump(summary, output, sort_keys=True, indent=2)
    output.write("\n")
print(f"REHEARSAL_WORKER_HANDOFF=health:{worker[-1][2]} training:{worker[-1][3]} durable_sources:{worker[-1][12]}")
PY
}

validate_standalone_rehearsal_evidence() {
python3 - "$REHEARSAL_SCENARIO" "$probe_log" "$writer_log" "$REHEARSAL_ROOT/healthcheck-ledger.tsv" \
  "$telemetry_log" "$auth_log" "$readiness_failure_log" "$candidate_start_failure_log" \
  "$database_readiness_failure_log" "$interrupted_cutover_log" "$rollback_write_log" \
  "$REHEARSAL_ROOT/populated-migration.tsv" "$REHEARSAL_ROOT/summary.json" "$DEPLOY_SHA" "$BASE_SHA" <<'PY'
import hashlib
import json
import os
import re
import sys

(scenario, probe_path, write_path, ledger_path, telemetry_path, auth_path, readiness_path,
 start_failure_path, database_failure_path, interrupted_path, rollback_path, migration_path,
 summary_path, candidate_sha, base_sha) = sys.argv[1:]
probes = [json.loads(line) for line in open(probe_path, encoding="utf-8") if line.strip()]
timestamps = [row.get("observed_at_epoch_ms") for row in probes]
if (not probes or any(row.get("status") != "200" for row in probes)
        or any(not isinstance(value, int) or isinstance(value, bool) for value in timestamps)
        or any(right <= left for left, right in zip(timestamps, timestamps[1:]))
        or max((right - left for left, right in zip(timestamps, timestamps[1:])), default=0) > 10000):
    raise SystemExit("Standalone scenario HTTPS availability evidence is incomplete.")
writes = [json.loads(line)["committed_at_epoch_ms"] for line in open(write_path, encoding="utf-8") if line.strip()]
ledger = [line for line in open(ledger_path, encoding="utf-8") if line.strip()]
telemetry = [json.loads(line) for line in open(telemetry_path, encoding="utf-8") if line.strip()]
auth = [line.rstrip("\n").split("\t") for line in open(auth_path, encoding="utf-8") if line.strip()]
expected_auth = [["callback", "200", "session-created"], ["baseline", "200", "user-match"],
                 ["password-setup", "200", "completed"], ["login", "200", "user-match"],
                 ["sign-out", "200", "accepted"], ["after-sign-out", "200", "null-session"]]
if not writes or len(writes) != len(ledger) or not telemetry or auth != expected_auth:
    raise SystemExit("Standalone scenario persisted-write, telemetry, or Auth evidence is incomplete.")

if scenario == "migration":
    with open(migration_path, encoding="utf-8") as evidence:
        rows = [line.rstrip("\n").split("\t", 1) for line in evidence if line.strip()]
    values = dict(rows)
    before = values.get("raw_provenance_before_sha256", "")
    after = values.get("raw_provenance_after_sha256", "")
    controlled_failure = next((row[1].split("\t") for row in rows if row[0] == "controlled_failure"), [])
    migration_checks = {
        "candidate_sha": values.get("candidate_sha") == candidate_sha,
        "base_sha": values.get("base_sha") == base_sha,
        "baseline_through": values.get("baseline_through") == "20261122140000_session_load_assessment",
        "raw_provenance_fingerprint": bool(re.fullmatch(r"[a-f0-9]{64}", before)) and before == after,
        "encrypted_backup_restore": values.get("encrypted_backup_restore") == "verified",
        "controlled_failure": bool(controlled_failure) and controlled_failure[-1] == "partial_ddl_absent_verified:true",
        "v7_profile_invalidation": values.get("v7_profile_invalidation") == "verified for profiles 1,2,3",
        "forward_recovery": values.get("forward_recovery") == "verified",
        "previous_app_after_migration": values.get("previous_app_after_migration") == "healthy",
    }
    failed_checks = [name for name, passed in migration_checks.items() if not passed]
    if failed_checks:
        raise SystemExit("Standalone populated-migration evidence failed: " + ", ".join(failed_checks))
    files = [probe_path, write_path, ledger_path, telemetry_path, auth_path, migration_path]
elif scenario == "failures":
    expected_rows = {
        readiness_path: ["readiness-rollback", "passed", "injected_candidate_failure=true", "prior_slot=bodycast-app-prod"],
        start_failure_path: ["candidate-start-failure", "injected", "42", "parent-route", "bodycast-app-prod", "parent-healthy", "true", "candidate-absent", "true"],
        database_failure_path: ["database-readiness-failure", "injected", "candidate-db-network-disconnected", "parent-route", "bodycast-app-prod", "parent-healthy", "true", "db-healthy", "true", "db-select-1", "true", "candidate-absent", "true"],
        interrupted_path: ["interrupted-cutover", "TERM", "143", "prior-route", "bodycast-app-prod", "route-restored", "true", "parent-healthy", "true", "worker-owner-preserved", "true", "recovery-evidence-cleared", "true"],
    }
    for path, expected in expected_rows.items():
        rows = [line.rstrip("\n").split("\t") for line in open(path, encoding="utf-8") if line.strip()]
        if rows != [expected]:
            raise SystemExit(f"Standalone failure evidence is incomplete: {os.path.basename(path)}")
    files = [probe_path, write_path, ledger_path, telemetry_path, auth_path, readiness_path,
             start_failure_path, database_failure_path, interrupted_path]
elif scenario == "cutover-rollback":
    rows = [line.rstrip("\n").split("\t") for line in open(rollback_path, encoding="utf-8") if line.strip()]
    if (len(rows) != 1 or len(rows[0]) != 8 or rows[0][0:2] != ["cutover-rollback", "201"]
            or not rows[0][2].isdigit() or rows[0][3:5] != ["read-back", "200"]
            or not rows[0][5].isdigit() or not rows[0][6].isdigit() or not rows[0][7].isdigit()
            or int(rows[0][6]) - int(rows[0][5]) != int(rows[0][7]) or int(rows[0][7]) > 30000):
        raise SystemExit("Standalone cutover/rollback write and recovery evidence is incomplete.")
    files = [probe_path, write_path, ledger_path, telemetry_path, auth_path, rollback_path]
else:
    raise SystemExit("Unsupported standalone rehearsal evidence scenario.")

summary = {"candidateSha": candidate_sha, "baseSha": base_sha, "scenario": scenario,
           "probeCount": len(probes),
           "probeMaxGapMs": max((right - left for left, right in zip(timestamps, timestamps[1:])), default=0),
           "syntheticWriteCount": len(writes), "telemetrySamples": len(telemetry),
           "authSessionPhases": [row[0] for row in auth],
           "evidenceSha256": {os.path.basename(path): hashlib.sha256(open(path, "rb").read()).hexdigest() for path in files}}
with open(summary_path, "w", encoding="utf-8") as output:
    json.dump(summary, output, sort_keys=True, indent=2)
    output.write("\n")
print(f"REHEARSAL_SCENARIO_EVIDENCE=verified scenario:{scenario} candidate_sha:{candidate_sha}")
PY
}

validate_rehearsal_evidence() {
  if [[ "${1:-full}" == worker-handoff ]]; then
    validate_worker_handoff_evidence
    return
  fi
  if [[ "${1:-full}" != full ]]; then
    validate_standalone_rehearsal_evidence
    return
  fi
  validate_full_rehearsal_evidence
}

validate_full_rehearsal_evidence() {
python3 - "$probe_log" "$writer_log" "$phase_log" "$REHEARSAL_ROOT/healthcheck-ledger.tsv" "$write_summary" "$write_digest" "$probe_digest" "$write_log_digest" "$telemetry_log" "$auth_log" "$rollback_write_log" "$readiness_failure_log" "$candidate_start_failure_log" "$database_readiness_failure_log" "$interrupted_cutover_log" "$worker_handoff_log" "$REHEARSAL_ROOT/summary.json" "$DEPLOY_SHA" "$BASE_SHA" <<'PY'
import json
import hashlib
import os
import sys

probe_path, write_path, phase_path, database_ledger_path, database_count, write_digest, probe_digest, write_log_digest, telemetry_path, auth_path, rollback_path, readiness_path, start_failure_path, database_readiness_path, interrupted_cutover_path, worker_handoff_path, summary_path, deploy_sha, base_sha = sys.argv[1:]
rows = []
with open(probe_path, encoding="utf-8") as evidence:
    rows = [json.loads(line) for line in evidence if line.strip()]
if len(rows) < 10:
    raise SystemExit("Continuous probe evidence is incomplete.")
if any(row.get("status") != "200" for row in rows):
    raise SystemExit("A continuous HTTPS probe failed during rehearsal.")
probe_timestamps = [row["observed_at_epoch_ms"] for row in rows]
if any(not isinstance(timestamp, int) or isinstance(timestamp, bool) for timestamp in probe_timestamps):
    raise SystemExit("Continuous HTTPS probe timestamps must be integer epoch milliseconds.")
if any(right <= left for left, right in zip(probe_timestamps, probe_timestamps[1:])):
    raise SystemExit("Continuous probe timestamps are not strictly increasing.")
max_gap_ms = max((right - left for left, right in zip(probe_timestamps, probe_timestamps[1:])), default=0)
if max_gap_ms > 10000:
    raise SystemExit("Continuous HTTPS probe cadence exceeded the 10-second tolerance.")
with open(write_path, encoding="utf-8") as evidence:
    writes = [json.loads(line)["committed_at_epoch_ms"] for line in evidence if line.strip()]
if len(writes) != int(database_count) or not writes or len(write_digest) != 64:
    raise SystemExit("Committed synthetic writes do not match the persisted database ledger.")
with open(telemetry_path, encoding="utf-8") as evidence:
    telemetry = [json.loads(line) for line in evidence if line.strip()]
def valid_telemetry(row):
    database_stats = [int(value) for value in row["database_stats"].split("|")]
    loadavg = [float(value) for value in row["host_loadavg"]]
    disk_io = [line.split(":") for line in row["host_disk_io"]]
    container_states = [state.split("|") for state in row["container_states"]]
    systemd_services = [service.split("|") for service in row["systemd_services"]]
    return (row["host_cpu_count"] > 0 and row["host_mem_available_kib"] > 0
            and row["host_home_disk_available_kib"] > 0 and len(loadavg) == 3 and all(value >= 0 for value in loadavg)
            and row["host_oom_kills"] >= 0 and disk_io and all(len(device) == 3 and int(device[1]) >= 0 and int(device[2]) >= 0 for device in disk_io)
            and len(database_stats) == 4 and database_stats[0] > 0 and database_stats[1] > 0
            and database_stats[2] > 0 and database_stats[3] >= 0 and row["containers"]
            and container_states and all(len(state) == 4 and state[0] and state[1]
                                         and state[2] in {"created", "restarting", "running", "removing", "paused", "exited", "dead"}
                                         and state[3] for state in container_states)
            and systemd_services and all(len(service) == 3 and service[0] and service[1] and service[2] for service in systemd_services))
if not telemetry or not all(valid_telemetry(row) for row in telemetry):
    raise SystemExit("Runtime resource and database telemetry is incomplete.")
with open(auth_path, encoding="utf-8") as evidence:
    auth_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_auth_rows = [["callback", "200", "session-created"],
                      ["baseline", "200", "user-match"],
                      ["password-setup", "200", "completed"],
                      ["login", "200", "user-match"],
                      ["blue-to-green", "200", "user-match"],
                      ["green-to-blue", "200", "user-match"],
                      ["sign-out", "200", "accepted"],
                      ["after-sign-out", "200", "null-session"]]
if auth_rows != expected_auth_rows:
    raise SystemExit("Synthetic authenticated session continuity evidence is incomplete.")
with open(readiness_path, encoding="utf-8") as evidence:
    readiness_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_readiness = ["readiness-rollback", "passed", "injected_candidate_failure=true", "prior_slot=bodycast-app-prod"]
if readiness_rows != [expected_readiness]:
    raise SystemExit("Candidate readiness failure did not preserve the exact healthy parent route/app.")
with open(phase_path, encoding="utf-8") as evidence:
    windows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_phases = ["blue-to-green", "green-to-blue"]
if [window[0] for window in windows] != expected_phases:
    raise SystemExit("Deployment phase evidence is incomplete or out of order.")
for phase, start_ms, end_ms in windows:
    count = sum(int(start_ms) <= written_at <= int(end_ms) for written_at in writes)
    if not count:
        raise SystemExit(f"No durable concurrent write was observed during {phase}.")
    print(f"REHEARSAL_WRITE_WINDOW phase:{phase} count:{count}")
with open(rollback_path, encoding="utf-8") as evidence:
    rollback_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
if (len(rollback_rows) != 1 or len(rollback_rows[0]) != 8
        or rollback_rows[0][0:2] != ["cutover-rollback", "201"]
        or not rollback_rows[0][2].isdigit() or int(rollback_rows[0][2]) < 1
        or rollback_rows[0][3:5] != ["read-back", "200"]
        or any(not value.isdigit() for value in rollback_rows[0][5:8])
        or int(rollback_rows[0][6]) < int(rollback_rows[0][5])
        or int(rollback_rows[0][6]) - int(rollback_rows[0][5]) != int(rollback_rows[0][7])
        or int(rollback_rows[0][7]) > 30000):
    raise SystemExit("Candidate Training write was not read back after a timely compatible rollback.")
with open(start_failure_path, encoding="utf-8") as evidence:
    start_failure_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
if start_failure_rows != [["candidate-start-failure", "injected", "42", "parent-route", "bodycast-app-prod", "parent-healthy", "true", "candidate-absent", "true"]]:
    raise SystemExit("Candidate startup failure did not preserve the exact healthy parent route/app.")
with open(database_readiness_path, encoding="utf-8") as evidence:
    database_readiness_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_database_readiness = ["database-readiness-failure", "injected", "candidate-db-network-disconnected",
                               "parent-route", "bodycast-app-prod", "parent-healthy", "true",
                               "db-healthy", "true", "db-select-1", "true", "candidate-absent", "true"]
if database_readiness_rows != [expected_database_readiness]:
    raise SystemExit("Candidate DB-backed readiness failure did not preserve the healthy parent and database.")
with open(interrupted_cutover_path, encoding="utf-8") as evidence:
    interrupted_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_interrupted = ["interrupted-cutover", "TERM", "143", "prior-route", "bodycast-app-prod",
                        "route-restored", "true", "parent-healthy", "true", "worker-owner-preserved",
                        "true", "recovery-evidence-cleared", "true"]
if interrupted_rows != [expected_interrupted]:
    raise SystemExit("Interrupted cutover did not restore the healthy parent route and worker owner.")
with open(worker_handoff_path, encoding="utf-8") as evidence:
    worker_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
if (len(worker_rows) != 6 or len(worker_rows[0]) != 7 or len(worker_rows[-1]) != 13
        or worker_rows[0][0] != "prepared" or worker_rows[-1][0] != "completed"
        or worker_rows[0][1] != worker_rows[-1][1]
        or worker_rows[0][5] != f"{worker_rows[-1][2]}|0|t|t|{worker_rows[-1][3]}|0|t|t"
        or worker_rows[0][6] != deploy_sha or worker_rows[-1][4] != deploy_sha
        or worker_rows[-1][5] != "healthy" or worker_rows[-1][6] != worker_rows[-1][2]
        or worker_rows[-1][9] != worker_rows[-1][3]
        or worker_rows[-1][7:9] != ["t", "t"] or worker_rows[-1][10:12] != ["t", "t"]
        or worker_rows[-1][12] != "1|1|1"):
    raise SystemExit("Candidate worker sidecar did not complete both expected refresh generations with durable source writes.")
expected_worker_events = [
    ["event", "health-started", worker_rows[0][5].split("|")[0]],
    ["event", "health-completed", worker_rows[0][5].split("|")[0]],
    ["event", "training-started", worker_rows[0][5].split("|")[4]],
    ["event", "training-completed", worker_rows[0][5].split("|")[4]],
]
if any(len(row) != 4 or row[:3] != expected or not row[3].isdigit() or int(row[3]) < 1
       for row, expected in zip(worker_rows[1:-1], expected_worker_events)):
    raise SystemExit("Candidate worker handoff event evidence is missing an expected queue generation/attempt.")
if worker_rows[1][3] != worker_rows[2][3] or worker_rows[3][3] != worker_rows[4][3]:
    raise SystemExit("Candidate worker start and completion events do not match the same queue attempts.")
print(f"REHEARSAL_COMPATIBLE_ROLLBACK=app_write_survived:true elapsed_ms:{rollback_rows[0][7]}")
print(f"REHEARSAL_HTTP_PROBES=count:{len(rows)} failed:0 max_gap_ms:{max_gap_ms} cadence_seconds:1")
print(f"REHEARSAL_CONCURRENT_WRITES=count:{database_count} db_sha256:{write_digest} log_sha256:{write_log_digest} phase_windows:2/2")
print(f"REHEARSAL_PROBE_EVIDENCE=sha256:{probe_digest}")
files = [probe_path, write_path, phase_path, database_ledger_path, telemetry_path, auth_path, rollback_path, readiness_path, start_failure_path, database_readiness_path, interrupted_cutover_path]
files.extend([worker_handoff_path, os.path.join(os.path.dirname(summary_path), "populated-migration.tsv")])
summary = {
    "candidateSha": deploy_sha,
    "baseSha": base_sha,
    "probeCount": len(rows),
    "probeMaxGapMs": max_gap_ms,
    "probeStatuses": sorted({row["status"] for row in rows}),
    "syntheticWriteCount": int(database_count),
    "databaseLedgerSha256": write_digest,
    "windows": [window[0] for window in windows],
    "authSessionPhases": [row[0] for row in auth_rows],
    "readinessRollback": readiness_rows[0][0],
    "candidateStartFailure": start_failure_rows[0][0],
    "databaseReadinessFailure": database_readiness_rows[0][0],
    "interruptedCutover": interrupted_rows[0][0],
    "workerHandoff": {"profileId": int(worker_rows[-1][1]), "healthGeneration": int(worker_rows[-1][2]),
                       "trainingGeneration": int(worker_rows[-1][3]), "workerSha": worker_rows[-1][4],
                       "persistedSources": worker_rows[-1][12]},
    "telemetrySamples": len(telemetry),
    "evidenceSha256": {os.path.basename(path): hashlib.sha256(open(path, "rb").read()).hexdigest() for path in files},
}
with open(summary_path, "w", encoding="utf-8") as output:
    json.dump(summary, output, sort_keys=True, indent=2)
    output.write("\n")
PY
echo "REHEARSAL_RESULT=PASS sha=$DEPLOY_SHA base=$BASE_SHA https_port=$https_port rotations=blue-to-green,green-to-blue candidate_start_rollback=passed readiness_rollback=passed write_compatible_rollback=passed worker_handoff=passed concurrent_write_preservation=passed auth_session_continuity=passed"
}
