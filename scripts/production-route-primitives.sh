# Fixed production route primitives. Callers choose only maintenance or serving;
# route directives and upstream identity are never supplied as arbitrary text.

bodycast_assert_safe_routes_location() {
  local route_canonical route_parent parent_canonical route_mount stage_mount parent_prefix route_file
  [[ "$CADDY_ROUTES_PATH" == /* ]] || { echo "CADDY_ROUTES_PATH must be absolute." >&2; return 1; }
  [[ "$CADDY_ROUTES_PATH" != "/" ]] || { echo "CADDY_ROUTES_PATH may not be the filesystem root." >&2; return 1; }
  [[ -d "$CADDY_ROUTES_PATH" && ! -L "$CADDY_ROUTES_PATH" ]] || {
    echo "CADDY_ROUTES_PATH must be an existing non-symlink directory." >&2
    return 1
  }
  route_canonical="$(realpath -e "$CADDY_ROUTES_PATH")"
  [[ "$route_canonical" == "$CADDY_ROUTES_PATH" ]] || {
    echo "CADDY_ROUTES_PATH must be canonical." >&2
    return 1
  }
  route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
  [[ ! -L "$route_file" && ( ! -e "$route_file" || -f "$route_file" ) ]] || {
    echo "The live Caddy route must be a regular file or absent, never a symlink or special path." >&2
    return 1
  }
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  [[ "$route_parent" != "$CADDY_ROUTES_PATH" ]] || { echo "CADDY_ROUTES_PATH must be a dedicated non-root directory." >&2; return 1; }
  parent_canonical="$(realpath -e "$route_parent")"
  [[ "$parent_canonical" == "$route_parent" ]] || { echo "The staging parent must be canonical." >&2; return 1; }
  if [[ "$route_parent" == "/" ]]; then parent_prefix="/"; else parent_prefix="${route_parent}/"; fi
  [[ "$route_canonical" == "$parent_prefix"* && "$route_canonical" != "$route_parent" ]] || {
    echo "The staging parent must be strictly outside the live routes directory." >&2
    return 1
  }
  route_mount="$(stat -c '%d:%m' "$CADDY_ROUTES_PATH")"
  stage_mount="$(stat -c '%d:%m' "$route_parent")"
  [[ "$route_mount" == "$stage_mount" ]] || {
    echo "Cannot atomically replace the live route from its staging parent." >&2
    return 1
  }
}

bodycast_has_staged_route() {
  local route_parent staged
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  for staged in "$route_parent"/.bodycast-route-stage.*; do
    [[ -e "$staged" || -L "$staged" ]] || continue
    return 0
  done
  return 1
}

bodycast_route_state_known() {
  local marker="$(dirname "$CADDY_ROUTES_PATH")/.bodycast-route-unknown"
  if [[ -e "$marker" || -L "$marker" ]] || bodycast_has_staged_route; then
    echo "Automatic blue-green rotation is blocked because Caddy route state is unresolved. Reconcile the loaded route before clearing its recovery evidence." >&2
    return 1
  fi
}

bodycast_assert_slot_alias() {
  local alias="$1" container="$2" expected_id=""
  if expected_id="$(docker container inspect --format '{{.Id}}' "$container" 2>/dev/null)"; then
    [[ "$expected_id" =~ ^[a-f0-9]{64}$ ]] || { echo "The expected app slot identity is malformed." >&2; return 1; }
    # A release stops the standby slot, and a stopped container holds no address on the network.
    if [[ "$(docker container inspect --format '{{.State.Status}}' "$container")" == "exited" ]]; then expected_id=""; fi
  else
    expected_id=""
  fi
  docker network inspect gymbeam-internal \
    | node "$ROOT_DIR/scripts/production-network-alias-check.mjs" "$alias" "$expected_id"
}

bodycast_mark_route_state_unknown() {
  local marker_dir="$(dirname "$CADDY_ROUTES_PATH")" marker temporary
  bodycast_assert_safe_routes_location || return 1
  marker="$marker_dir/.bodycast-route-unknown"
  if [[ -e "$marker" || -L "$marker" ]]; then
    [[ -f "$marker" && ! -L "$marker" ]] || return 1
    return 0
  fi
  temporary="$(mktemp "$marker_dir/.bodycast-route-unknown.XXXXXX")" || return 1
  if ! { printf 'state=unknown\nreason=blue-green-route-rollback\n' > "$temporary"; } \
      || ! chmod 0600 "$temporary" \
      || ! sync -f "$temporary" \
      || ! mv -f -- "$temporary" "$marker" \
      || ! sync -f "$marker_dir" \
      || [[ ! -f "$marker" || -L "$marker" ]]; then
    rm -f -- "$temporary"
    echo "Could not persist the unresolved Caddy route sentinel." >&2
    return 1
  fi
}
bodycast_new_maintenance_marker() {
  local release_prefix="${DEPLOY_SHA:-${RELEASE_SHA:-manual}}"
  printf '%s-%s-%s-%s\n' "${release_prefix:0:12}" "$(date -u +%Y%m%dT%H%M%SZ)" "$$" "$RANDOM$RANDOM"
}

bodycast_public_https_origin() {
  local port="${BODYCAST_REHEARSAL_HTTPS_PORT:-}"
  if [[ "${BODYCAST_ISOLATED_REHEARSAL:-0}" == "1" ]]; then
    [[ "$APP_HOST" == "localhost" && "$port" =~ ^[0-9]{4,5}$ ]] \
      && (( port >= 1024 && port <= 65535 )) || {
      echo "Isolated rehearsal HTTPS must use localhost and a dedicated unprivileged port." >&2
      return 1
    }
    printf 'https://localhost:%s' "$port"
    return 0
  fi
  [[ -z "$port" ]] || {
    echo "Rehearsal HTTPS port is not valid outside the isolated rehearsal entrypoint." >&2
    return 1
  }
  printf 'https://%s' "$APP_HOST"
}

bodycast_render_route_header() {
  local maintenance_marker="${1:-}" https_origin
  https_origin="$(bodycast_public_https_origin)" || return 1
  cat <<EOF
http://${APP_HOST} {
    redir ${https_origin}{uri} permanent
}

${APP_HOST} {
    encode zstd gzip
    header {
        -Server
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
EOF
  if [[ -n "$maintenance_marker" ]]; then
    cat <<EOF
        Cache-Control "no-store"
        X-BodyCast-Deploy-Maintenance "${maintenance_marker}"
EOF
  fi
  printf '%s\n' '    }'
}

bodycast_stage_maintenance_route_config() {
  local marker="$1" route_parent temporary
  [[ "$marker" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || { echo "Maintenance marker is invalid." >&2; return 1; }
  bodycast_assert_safe_routes_location || return 1
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  temporary="$(mktemp "${route_parent}/.bodycast-route-stage.XXXXXX")" || return 1
  {
    bodycast_render_route_header "$marker"
    cat <<EOF
    respond "BodyCast is temporarily unavailable while the model is updated." 503
}
EOF
  } > "$temporary"
  chmod 0644 "$temporary"
  if ! docker exec -i gymbeam-caddy caddy validate --adapter caddyfile --config - < "$temporary"; then
    rm -f -- "$temporary"
    echo "Caddy rejected the staged maintenance route." >&2
    return 1
  fi
  BODYCAST_ROUTE_STAGE_PATH="$temporary"
}

bodycast_stage_serving_route_config() {
  local route_parent temporary upstream="${1:-bodycast-app-prod}"
  [[ "$upstream" == "bodycast-app-prod" || "$upstream" == "bodycast-app-candidate" ]] || {
    echo "Serving route upstream is not an approved BodyCast app slot." >&2
    return 1
  }
  bodycast_assert_safe_routes_location || return 1
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  temporary="$(mktemp "${route_parent}/.bodycast-route-stage.XXXXXX")" || return 1
  {
    bodycast_render_route_header
    cat <<EOF
    reverse_proxy $upstream:3000
}
EOF
  } > "$temporary"
  chmod 0644 "$temporary"
  if ! docker exec -i gymbeam-caddy caddy validate --adapter caddyfile --config - < "$temporary"; then
    rm -f -- "$temporary"
    echo "Caddy rejected the staged serving route." >&2
    return 1
  fi
  if ! sync -f "$temporary" || ! sync -f "$route_parent"; then
    rm -f -- "$temporary"
    echo "Could not durably stage the serving route before publication." >&2
    return 1
  fi
  BODYCAST_ROUTE_STAGE_PATH="$temporary"
}

bodycast_publish_staged_route() {
  local temporary="$1" route_parent route_file
  bodycast_assert_safe_routes_location || return 1
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
  [[ "$temporary" == "$route_parent"/.bodycast-route-stage.* && -f "$temporary" && ! -L "$temporary" ]] || {
    echo "Staged route path is not an approved fixed-route temporary file." >&2
    return 1
  }
  mv -f -- "$temporary" "$route_file"
}

bodycast_maintenance_marker_from_route() {
  local route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy" marker expected_file exact=false
  [[ -f "$route_file" && ! -L "$route_file" ]] || { echo "Maintenance route is missing or unsafe." >&2; return 1; }
  marker="$(sed -n 's/^[[:space:]]*X-BodyCast-Deploy-Maintenance "\([A-Za-z0-9][A-Za-z0-9._-]*\)"[[:space:]]*$/\1/p' "$route_file")"
  [[ "$marker" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || { echo "Maintenance route marker is missing or invalid." >&2; return 1; }
  expected_file="$(mktemp)"
  {
    bodycast_render_route_header "$marker"
    cat <<EOF
    respond "BodyCast is temporarily unavailable while the model is updated." 503
}
EOF
  } > "$expected_file"
  cmp -s "$expected_file" "$route_file" && exact=true
  rm -f -- "$expected_file"
  [[ "$exact" == true ]] || { echo "Caddy route is not the exact fixed maintenance route." >&2; return 1; }
  printf '%s\n' "$marker"
}

bodycast_verify_exact_maintenance_route() {
  # Full Caddyfile validation belongs to the writer-drain/preflight gate.
  # This helper verifies route-file identity; callers that need active-route
  # evidence pair it with the public maintenance probe.
  bodycast_maintenance_marker_from_route >/dev/null || return 1
}

bodycast_serving_upstream_from_route_file() {
  local route_parent route_file="${1:-${CADDY_ROUTES_PATH%/}/bodycast.caddy}" upstream
  bodycast_assert_safe_routes_location || return 1
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  [[ "$route_file" == "${CADDY_ROUTES_PATH%/}/bodycast.caddy" \
    || "$route_file" == "$route_parent"/.bodycast-route-stage.* ]] || {
    echo "Serving upstream can only be read from the live route or a staged route in its fixed directory." >&2
    return 1
  }
  [[ -f "$route_file" && ! -L "$route_file" ]] || { echo "Serving route is missing or unsafe." >&2; return 1; }
  for upstream in bodycast-app-prod bodycast-app-candidate; do
    if cmp -s <(
      bodycast_render_route_header
      printf '%s\n' "    reverse_proxy $upstream:3000" '}'
    ) "$route_file"; then
      printf '%s\n' "$upstream"
      return 0
    fi
  done
  echo "No exact active BodyCast app slot could be derived from the live Caddy route." >&2
  return 1
}

bodycast_loaded_serving_upstream() {
  local admin_source script_dir
  if ! admin_source="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/run/caddy-admin"}}{{.Source}}{{end}}{{end}}' gymbeam-caddy)" \
      || [[ -z "$admin_source" ]]; then
    echo "The permissioned Caddy admin socket is not available through a host-mounted path." >&2
    return 1
  fi
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  node "$script_dir/production-caddy-upstream.mjs" "${admin_source%/}/admin.sock" "$APP_HOST"
}

bodycast_reconcile_unknown_route() {
  local marker_dir marker upstream loaded_upstream staged recovery_stage="" staged_count=0 marker_present=false staged_route=false
  local -a staged_files=()
  marker_dir="$(dirname "$CADDY_ROUTES_PATH")"
  marker="$marker_dir/.bodycast-route-unknown"
  if [[ -e "$marker" || -L "$marker" ]]; then marker_present=true; fi
  if bodycast_has_staged_route; then staged_route=true; fi
  [[ "$marker_present" == true || "$staged_route" == true ]] || return 0
  bodycast_assert_safe_routes_location || return 1
  if [[ "$marker_present" == true ]]; then
    [[ -f "$marker" && ! -L "$marker" ]] || {
      echo "The unresolved route marker is malformed; automatic reconciliation is blocked." >&2
      return 1
    }
    if ! cmp -s <(printf 'state=unknown\nreason=blue-green-route-rollback\n') "$marker"; then
      echo "The unresolved route marker is malformed; automatic reconciliation is blocked." >&2
      return 1
    fi
  fi
  for staged in "$marker_dir"/.bodycast-route-stage.*; do
    [[ -e "$staged" || -L "$staged" ]] || continue
    [[ -f "$staged" && ! -L "$staged" ]] || {
      echo "A staged route recovery file is malformed; automatic reconciliation is blocked." >&2
      return 1
    }
    staged_count=$((staged_count + 1))
    recovery_stage="$staged"
    staged_files+=("$staged")
  done
  if [[ "$marker_present" != true && "$staged_count" -gt 0 ]]; then
    upstream="$(bodycast_serving_upstream_from_route_file)" || return 1
    loaded_upstream="$(bodycast_loaded_serving_upstream)" || return 1
    [[ "$upstream" == "bodycast-app-prod" && "$loaded_upstream" == "$upstream" ]] || {
      echo "A staged route exists without its unresolved marker; route ownership is ambiguous and automatic reconciliation is blocked. It is not an exact unpublished production route." >&2
      return 1
    }
    for staged in "${staged_files[@]}"; do
      [[ "$(bodycast_serving_upstream_from_route_file "$staged")" == "bodycast-app-prod" ]] || {
        echo "A staged route exists without its unresolved marker; route ownership is ambiguous and automatic reconciliation is blocked. It is not an exact unpublished production route." >&2
        return 1
      }
    done
    bodycast_verify_exact_serving_route bodycast-app-prod || return 1
    BODYCAST_BLUE_GREEN_SERVING=1 bodycast_probe_public_current_app || return 1
    [[ ! -e "$marker" && ! -L "$marker" ]] || {
      echo "Route recovery evidence changed during unpublished-stage validation; automatic reconciliation is blocked." >&2
      return 1
    }
    for staged in "${staged_files[@]}"; do
      [[ -f "$staged" && ! -L "$staged" \
        && "$(bodycast_serving_upstream_from_route_file "$staged")" == "bodycast-app-prod" ]] || {
        echo "A staged route changed during unpublished-stage validation; automatic reconciliation is blocked." >&2
        return 1
      }
      rm -f -- "$staged" || {
        echo "An exact unpublished production route stage could not be removed." >&2
        return 1
      }
    done
    sync -f "$marker_dir" || {
      echo "Unpublished production route stages were removed but cleanup was not durable." >&2
      return 1
    }
    bodycast_route_state_known || return 1
    printf 'Removed %s exact unpublished production route stage(s) after confirming the loaded production route is healthy.\n' "$staged_count" >&2
    return 0
  fi
  if [[ "$marker_present" == true && "$staged_count" -gt 0 ]]; then
    [[ "$staged_count" -eq 1 ]] || {
      echo "Multiple staged routes remain with an unresolved marker; prior route recovery is ambiguous and blocked." >&2
      return 1
    }
    upstream="$(bodycast_serving_upstream_from_route_file "$recovery_stage")" || return 1
    if ! bodycast_publish_staged_route "$recovery_stage" || ! sync -f "$marker_dir"; then
      echo "Could not restore the sole exact staged prior route; recovery evidence is retained." >&2
      return 1
    fi
    echo "Restored the sole exact staged prior route before reconciling the loaded Caddy route." >&2
  else
    upstream="$(bodycast_serving_upstream_from_route_file)" || return 1
    if [[ "$marker_present" == true && "$upstream" == "bodycast-app-candidate" ]]; then
      echo "The unresolved route marker has no saved prior route; refusing to accept the candidate slot during recovery." >&2
      return 1
    fi
  fi
  if ! timeout 8s docker exec gymbeam-caddy caddy reload \
    --address unix//run/caddy-admin/admin.sock \
    --config /etc/caddy/Caddyfile \
      || ! bodycast_verify_exact_serving_route "$upstream" \
      || ! BODYCAST_BLUE_GREEN_SERVING=1 bodycast_probe_public_current_app; then
    echo "Caddy route reconciliation did not confirm the exact healthy app; route recovery evidence is retained." >&2
    return 1
  fi
  if [[ "$marker_present" == true ]] && ! rm -f -- "$marker"; then
    echo "The serving route was confirmed, but its unresolved marker could not be cleared." >&2
    return 1
  fi
  for staged in "$marker_dir"/.bodycast-route-stage.*; do
    [[ -e "$staged" || -L "$staged" ]] || continue
    rm -f -- "$staged" || {
      echo "The serving route was confirmed, but staged recovery evidence could not be cleared." >&2
      return 1
    }
  done
  sync -f "$marker_dir" || {
    echo "The serving route was confirmed, but recovery cleanup was not durable." >&2
    return 1
  }
  bodycast_route_state_known || return 1
  printf 'Reconciled the loaded Caddy route to the healthy %s app slot and cleared stale route evidence.\n' "$upstream" >&2
}

bodycast_current_serving_upstream() {
  local route_upstream
  bodycast_route_state_known || return 1
  route_upstream="$(bodycast_serving_upstream_from_route_file)" || return 1
  if ! bodycast_verify_exact_serving_route "$route_upstream"; then
    bodycast_mark_route_state_unknown || echo "Loaded and on-disk Caddy route state remains unresolved." >&2
    echo "Could not confirm that the loaded Caddy upstream matches the exact on-disk BodyCast route; deployment is blocked before Docker mutation." >&2
    return 1
  fi
  printf '%s\n' "$route_upstream"
}

# Slot that the pre-DDL capture recorded as the healthy prior app. Schema-change
# blue-green paths derive previous and candidate from this record, never from a
# fixed slot name: once a release has moved traffic to bodycast-app-candidate,
# bodycast-app-prod is the slot the next release must be built into.
bodycast_captured_prior_slot() {
  local capture_path verified_capture captured_id captured_name
  [[ -n "${ROOT_DIR:-}" ]] || { echo "Captured prior-app slot selection needs ROOT_DIR." >&2; return 1; }
  capture_path="$(git rev-parse --absolute-git-dir 2>/dev/null)/bodycast-production-pre-ddl-release" || return 1
  [[ -f "$capture_path" && ! -L "$capture_path" ]] || {
    echo "Schema-change slot selection requires the captured prior-app record." >&2
    return 1
  }
  verified_capture="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" --verify-record < "$capture_path")" || {
    echo "Schema-change slot selection requires a valid captured prior-app record." >&2
    return 1
  }
  captured_id="$(printf '%s' "$verified_capture" | node --input-type=module -e '
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const record = JSON.parse(input);
    if (!record || record.previousHealth !== "healthy" || !/^[a-f0-9]{64}$/.test(record.previousContainerId ?? ""))
      throw new Error("Captured prior-app container ID is invalid.");
    process.stdout.write(record.previousContainerId);
  ')" || return 1
  [[ "$captured_id" =~ ^[a-f0-9]{64}$ ]] || { echo "Captured prior-app container ID is malformed." >&2; return 1; }
  captured_name="$(docker inspect --format '{{.Name}}' "$captured_id" 2>/dev/null | sed 's#^/##')" || return 1
  case "$captured_name" in
    bodycast-app-prod|bodycast-app-candidate) printf '%s\n' "$captured_name" ;;
    *) echo "Captured prior-app ID does not resolve to an approved slot." >&2; return 1 ;;
  esac
}

bodycast_verify_exact_serving_route() {
  local route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy" upstream="${1:-bodycast-app-prod}"
  local loaded_upstream
  [[ "$upstream" == "bodycast-app-prod" || "$upstream" == "bodycast-app-candidate" ]] || {
    echo "Serving route upstream is not an approved BodyCast app slot." >&2
    return 1
  }
  [[ -f "$route_file" && ! -L "$route_file" ]] || { echo "Serving route is missing or unsafe." >&2; return 1; }
  if ! cmp -s <(
    bodycast_render_route_header
    printf '%s\n' "    reverse_proxy $upstream:3000" '}'
  ) "$route_file"; then
    echo "Live Caddy route is not the exact fixed serving route." >&2
    return 1
  fi
  # The writer-drain/preflight gate validates the complete active Caddyfile;
  # staged route bytes are validated before publication. Here, use the exact
  # live file and loaded Admin API upstream as route identity evidence.
  loaded_upstream="$(bodycast_loaded_serving_upstream)" || return 1
  [[ "$loaded_upstream" == "$upstream" ]] || {
    echo "Loaded Caddy upstream $loaded_upstream does not match the expected $upstream route." >&2
    return 1
  }
}

bodycast_probe_public_maintenance() {
  local marker="$1" headers body status
  headers="$(mktemp)"
  body="$(mktemp)"
  if ! status="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 15 \
    --dump-header "$headers" --output "$body" --write-out '%{http_code}' "$(bodycast_public_https_origin)/")"; then
    rm -f -- "$headers" "$body"
    echo "Public maintenance probe failed to reach APP_HOST." >&2
    return 1
  fi
  if [[ "$status" != "503" ]] \
      || ! grep -Fqx 'BodyCast is temporarily unavailable while the model is updated.' "$body" \
      || ! awk -v expected="$marker" 'BEGIN { IGNORECASE = 1 } /^X-BodyCast-Deploy-Maintenance:/ { sub(/^[^:]*:[[:space:]]*/, ""); sub(/[[:space:]]*\r$/, ""); if ($0 == expected) found = 1 } END { exit !found }' "$headers" \
      || ! awk 'BEGIN { IGNORECASE = 1 } /^Cache-Control:/ { sub(/^[^:]*:[[:space:]]*/, ""); sub(/[[:space:]]*\r$/, ""); if (tolower($0) == "no-store") found = 1 } END { exit !found }' "$headers"; then
    rm -f -- "$headers" "$body"
    echo "Public maintenance probe did not return the exact uncached per-attempt 503 response." >&2
    return 1
  fi
  rm -f -- "$headers" "$body"
}

bodycast_probe_public_candidate_observational() {
  local headers body status
  bodycast_probe_public_current_app || return 1
  [[ "${BODYCAST_AUTH_MULTIUSER_SERVE:-0}" == "1" ]] || return 0

  # Check the public Auth boundary without depending on any user's history.
  headers="$(mktemp)"
  body="$(mktemp)"
  if ! status="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 20 \
    --dump-header "$headers" --output "$body" --write-out '%{http_code}' \
    "$(bodycast_public_https_origin)/login")" \
      || [[ "$status" != "200" ]]; then
    rm -f -- "$headers" "$body"
    echo "Public BodyCast login page probe failed for /login." >&2
    return 1
  fi
  rm -f -- "$headers" "$body"

  headers="$(mktemp)"
  body="$(mktemp)"
  if ! status="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 20 \
    --dump-header "$headers" --output "$body" --write-out '%{http_code}' \
    "$(bodycast_public_https_origin)/api/v1/days?limit=1")" \
      || [[ "$status" != "401" ]] \
      || ! grep -Eq '"error"[[:space:]]*:[[:space:]]*"unauthorized"' "$body"; then
    rm -f -- "$headers" "$body"
    echo "Auth candidate did not keep anonymous Training history access protected." >&2
    return 1
  fi
  rm -f -- "$headers" "$body"

  printf '%s\n' "BODYCAST_AUTH_LOGIN_PUBLIC=yes" "BODYCAST_AUTH_HISTORY_ANONYMOUS=unauthorized"
}

bodycast_probe_public_current_app() {
  local endpoint headers body status
  local endpoints=(/api/health)
  if [[ "${BODYCAST_MIGRATION_FREE_SERVE:-0}" == "1" || "${BODYCAST_BLUE_GREEN_SERVING:-0}" == "1" ]]; then
    endpoints+=(/api/readiness)
  fi
  for endpoint in "${endpoints[@]}"; do
    headers="$(mktemp)"
    body="$(mktemp)"
    if ! status="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 15 \
      --dump-header "$headers" --output "$body" --write-out '%{http_code}' "$(bodycast_public_https_origin)${endpoint}")" \
        || [[ "$status" != "200" ]] || ! grep -Fq '"status":"ok"' "$body"; then
      rm -f -- "$headers" "$body"
      echo "Public serving probe failed for ${endpoint}." >&2
      return 1
    fi
    rm -f -- "$headers" "$body"
  done
}
