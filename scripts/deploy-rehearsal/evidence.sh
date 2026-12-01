finalize_rehearsal_evidence() {
signout_status="$(curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" --cookie-jar "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data '{}' "https://localhost:$https_port/api/auth/sign-out")"
[[ "$signout_status" == 200 ]] || fail "synthetic Auth sign-out failed with HTTP $signout_status"
printf 'sign-out\t200\taccepted\n' >> "$auth_log"
assert_auth_session after-sign-out absent

touch "$probe_stop" "$writer_stop" "$telemetry_stop"
wait "$probe_pid" || fail "continuous HTTP probe stopped unexpectedly"
probe_pid=""
wait "$writer_pid" || fail "concurrent-write capture stopped unexpectedly"
writer_pid=""
wait "$telemetry_pid" || fail "runtime resource/DB telemetry stopped unexpectedly: $(<"$telemetry_failed")"
telemetry_pid=""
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
validate_rehearsal_evidence() {
python3 - "$probe_log" "$writer_log" "$phase_log" "$REHEARSAL_ROOT/healthcheck-ledger.tsv" "$write_summary" "$write_digest" "$probe_digest" "$write_log_digest" "$telemetry_log" "$auth_log" "$rollback_write_log" "$candidate_start_failure_log" "$database_readiness_failure_log" "$interrupted_cutover_log" "$worker_handoff_log" "$REHEARSAL_ROOT/summary.json" "$DEPLOY_SHA" "$BASE_SHA" <<'PY'
import json
import hashlib
import os
import sys

probe_path, write_path, phase_path, database_ledger_path, database_count, write_digest, probe_digest, write_log_digest, telemetry_path, auth_path, rollback_path, start_failure_path, database_readiness_path, interrupted_cutover_path, worker_handoff_path, summary_path, deploy_sha, base_sha = sys.argv[1:]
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
    ["event", "training-started", worker_rows[0][5].split("|")[3]],
    ["event", "training-completed", worker_rows[0][5].split("|")[3]],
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
files = [probe_path, write_path, phase_path, database_ledger_path, telemetry_path, auth_path, rollback_path, start_failure_path, database_readiness_path, interrupted_cutover_path]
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
