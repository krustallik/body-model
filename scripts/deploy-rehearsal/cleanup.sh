cleanup_previous_rehearsal() {
  local name container_output network_output volume_output
  local -a containers=() networks=() stale_networks=() volumes=() stale_anonymous_volumes=()
  container_output="$(docker ps --all --format '{{.Names}}')" || fail "could not inspect rehearsal containers"
  network_output="$(docker network ls --format '{{.Name}}')" || fail "could not inspect rehearsal networks"
  volume_output="$(docker volume ls --format '{{.Name}}')" || fail "could not inspect rehearsal volumes"
  [[ -z "$container_output" ]] || mapfile -t containers <<< "$container_output"
  [[ -z "$network_output" ]] || mapfile -t networks <<< "$network_output"
  [[ -z "$volume_output" ]] || mapfile -t volumes <<< "$volume_output"
  for name in "${containers[@]}"; do
    case "$name" in
      bodycast-app-prod|bodycast-db-prod|bodycast-app-worker-prod|bodycast-app-candidate|gymbeam-caddy) ;;
      *) fail "unexpected container in the dedicated rehearsal daemon: $name" ;;
    esac
  done
  for name in "${networks[@]}"; do
    case "$name" in
      bridge|host|none) ;;
      bodycast-backend-prod|gymbeam-internal|bodycast-rehearsal-publish) stale_networks+=("$name") ;;
      *) fail "unexpected network in the dedicated rehearsal daemon: $name" ;;
    esac
  done
  for name in "${volumes[@]}"; do
    [[ "$name" == bodycast-postgres-prod ]] && continue
    [[ "$name" =~ ^[a-f0-9]{64}$ ]] || fail "unexpected volume in the dedicated rehearsal daemon: $name"
    stale_anonymous_volumes+=("$name")
  done
  for name in "${containers[@]}"; do docker rm --force "$name" >/dev/null || fail "could not remove stale rehearsal container: $name"; done
  for name in "${stale_networks[@]}"; do docker network rm "$name" >/dev/null || fail "could not remove stale rehearsal network: $name"; done
  for name in "${volumes[@]}"; do
    [[ "$name" == bodycast-postgres-prod ]] || continue
    docker volume rm "$name" >/dev/null || fail "could not remove stale rehearsal volume: $name"
  done
  for name in "${stale_anonymous_volumes[@]}"; do
    [[ -z "$(docker ps --all --filter "volume=$name" --format '{{.Names}}')" ]] \
      || fail "anonymous rehearsal volume is still attached to a container: $name"
    docker volume rm "$name" >/dev/null || fail "could not remove stale anonymous rehearsal volume: $name"
  done
  docker image prune --all --force >/dev/null || fail "could not remove unused images from the dedicated rehearsal daemon"
  docker builder prune --all --force >/dev/null || fail "could not remove stale build cache from the dedicated rehearsal daemon"
  if (( ${#containers[@]} + ${#stale_networks[@]} + ${#volumes[@]} + ${#stale_anonymous_volumes[@]} > 0 )); then
    printf 'REHEARSAL_STALE_RESOURCES_CLEANED=containers:%s networks:%s volumes:%s\n' \
      "${#containers[@]}" "${#stale_networks[@]}" "${#volumes[@]}"
  fi
}

cleanup_preflight() {
  local status=$?
  rm -f -- .env "${token_files[@]}" "${auth_cookie_jar:-}" "${auth_response:-}" \
    "$REHEARSAL_ROOT/run/profile-api-key.txt" "$REHEARSAL_ROOT/run/profile-api-key-response.json" \
    "$REHEARSAL_ROOT/run/profile-api-key-curl.conf"
  if [[ "$status" -ne 0 ]]; then
    echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2
  else
    rm -rf -- "$REHEARSAL_ROOT"
  fi
  exit "$status"
}

cleanup_rehearsal() {
  local status=$? cleanup_status=0
  local disk_budget_exceeded=false
  if [[ -n "${telemetry_failed:-}" && -f "$telemetry_failed" ]] \
    && grep -q '^DISK_BUDGET_FAILED ' "$telemetry_failed"; then
    disk_budget_exceeded=true
    IFS= read -r disk_budget_failure < "$telemetry_failed" || disk_budget_failure="unknown"
    printf 'REHEARSAL_DISK_BUDGET_FAILED=%s\n' "$disk_budget_failure" >&2
  fi
  for pid in "${probe_pid:-}" "${writer_pid:-}" "${telemetry_pid:-}" "${disk_budget_pid:-}" "${stopper_pid:-}"; do
    [[ -n "$pid" ]] && kill "$pid" >/dev/null 2>&1 || true
  done
  for pid in "${probe_pid:-}" "${writer_pid:-}" "${telemetry_pid:-}" "${disk_budget_pid:-}" "${stopper_pid:-}"; do
    [[ -n "$pid" ]] && wait "$pid" >/dev/null 2>&1 || true
  done
  local writers_stopped=true
  stop_rehearsal_deploy_group || writers_stopped=false
  stop_rehearsal_descendants "$REHEARSAL_ENTRYPOINT_PID" || writers_stopped=false
  if [[ "$writers_stopped" != true ]]; then
    echo "REHEARSAL_CLEANUP=DEFERRED_ACTIVE_DOCKER_WRITER" >&2
    echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2
    [[ "$status" -ne 0 ]] && exit "$status"
    exit 1
  fi
  if [[ "$status" -eq 0 || "$disk_budget_exceeded" == true ]]; then
    docker compose -f docker-compose.prod.yml --profile worker down --volumes --remove-orphans >/dev/null || cleanup_status=1
    docker rm --force gymbeam-caddy >/dev/null || cleanup_status=1
    docker network rm gymbeam-internal >/dev/null || cleanup_status=1
    docker network rm bodycast-rehearsal-publish >/dev/null || cleanup_status=1
    docker image prune --all --force >/dev/null || cleanup_status=1
    docker builder prune --all --force >/dev/null || cleanup_status=1
  fi
  rm -f -- .env "${token_files[@]}" "${route_header:-}" "${auth_cookie_jar:-}" "${auth_response:-}" \
    "$REHEARSAL_ROOT/run/profile-api-key.txt" "$REHEARSAL_ROOT/run/profile-api-key-response.json" \
    "$REHEARSAL_ROOT/run/profile-api-key-curl.conf" || cleanup_status=1
  if [[ "$status" -eq 0 && "$cleanup_status" -eq 0 ]]; then
    local -a evidence_files=(continuous-probes.jsonl concurrent-writes.jsonl
      healthcheck-ledger.tsv runtime-telemetry.jsonl auth-session-results.tsv summary.json)
    case "$REHEARSAL_SCENARIO" in
      full)
        evidence_files+=(deployment-windows.tsv rollback-write-results.tsv readiness-rollback.tsv
          candidate-start-failure.tsv database-readiness-failure.tsv interrupted-cutover.tsv
          worker-handoff.tsv populated-migration.tsv)
        ;;
      migration) evidence_files+=(populated-migration.tsv) ;;
      failures) evidence_files+=(readiness-rollback.tsv candidate-start-failure.tsv
        database-readiness-failure.tsv interrupted-cutover.tsv) ;;
      cutover-rollback) evidence_files+=(rollback-write-results.tsv) ;;
      worker-handoff) evidence_files+=(deployment-windows.tsv worker-handoff.tsv) ;;
      *) cleanup_status=1 ;;
    esac
    if tar --sort=name --mtime='UTC 1970-01-01' --owner=0 --group=0 --numeric-owner \
      -czf "$EVIDENCE_ARCHIVE" -C "$REHEARSAL_ROOT" "${evidence_files[@]}" \
      && chmod 600 -- "$EVIDENCE_ARCHIVE"; then
      rm -rf -- "$REHEARSAL_ROOT" || cleanup_status=1
    else
      cleanup_status=1
    fi
  fi
  if [[ "$status" -eq 0 || "$disk_budget_exceeded" == true ]]; then
    local disk_available_kib
    disk_available_kib="$(df -Pk "$HOME_REAL" | awk 'NR == 2 { print $4 }')"
    if [[ "$disk_available_kib" =~ ^[0-9]+$ ]] \
      && (( disk_available_kib >= REHEARSAL_DISK_RESERVE_KIB )); then
      printf 'REHEARSAL_DISK_RESERVE=verified available_kib:%s\n' "$disk_available_kib"
    else
      echo "REHEARSAL_DISK_RESERVE=FAILED available_kib=${disk_available_kib:-unknown}" >&2
      cleanup_status=1
    fi
  fi
  if [[ "$status" -eq 0 && "$cleanup_status" -eq 0 ]]; then
    echo "REHEARSAL_CLEANUP=complete"
    echo "REHEARSAL_EVIDENCE_ARCHIVE_READY=true"
    exit 0
  fi
  echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2
  [[ "$cleanup_status" -eq 0 ]] || echo "REHEARSAL_CLEANUP=INCOMPLETE" >&2
  [[ "$status" -ne 0 ]] && exit "$status"
  exit 1
}
