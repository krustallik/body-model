#!/usr/bin/env bash
# Daily encrypted copy of the production database, checked right after it is made, then the settings of the bots that
# live on the same server.
# Runs on the server from cron. Setup, restore steps and the copy to another machine: docs/operations/backups.md.
set -Eeuo pipefail
umask 077

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
container="${BODYCAST_BACKUP_CONTAINER:-bodycast-db-prod}"
directory="${BODYCAST_BACKUP_DIR:-/var/backups/bodycast/daily}"
key_file="${BODYCAST_BACKUP_KEY_FILE:-/root/.bodycast-release-backup-key}"
keep="${BODYCAST_BACKUP_KEEP:-3}"
min_free_gb="${BODYCAST_BACKUP_MIN_FREE_GB:-15}"
restore_weekday="${BODYCAST_BACKUP_RESTORE_WEEKDAY:-7}" # 1-7, Monday first; the full restore check runs on this day
node_bin="${BODYCAST_NODE:-$(command -v node || ls -d /opt/bodycast-node-*/bin/node 2>/dev/null | tail -1)}"
restore_container="bodycast-restore-check"
bots="${BODYCAST_BACKUP_BOTS_DIR:-/srv/GymbeamShifts}"
bots_admin="${BODYCAST_BACKUP_BOTS_ADMIN_DIR:-/var/lib/docker/volumes/gymbeamshifts_admin_manager_data/_data}"
keep_bots="${BODYCAST_BACKUP_KEEP_BOTS:-14}" # a few kilobytes each; a deleted bot is often noticed late

step="start"
unchecked="" # a copy that has not passed the checks yet; it must never push out a good one
db_user="$(docker exec "$container" printenv POSTGRES_USER)"
db_name="$(docker exec "$container" printenv POSTGRES_DB)"

# The site writes the owner a letter when the last good backup is too old or this script reports a failure.
report() {
  docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 --username "$db_user" --dbname "$db_name" >/dev/null \
    || echo "The result could not be stored for the owner's letter." >&2
}

on_exit() {
  local code=$?
  docker rm -f -v "$restore_container" >/dev/null 2>&1 || true
  if ((code != 0)); then
    [[ -z "$unchecked" ]] || rm -f -- "$unchecked"
    echo "Backup failed at: $step" >&2
    report <<SQL
INSERT INTO "OperationsSignal" ("name", "kind", "occurrences", "lastDetail") VALUES ('database_backup_failed', 'error', 1, '$step')
ON CONFLICT ("name") DO UPDATE SET "occurrences" = "OperationsSignal"."occurrences" + 1, "lastSeenAt" = now(), "lastDetail" = '$step';
SQL
  fi
}
trap on_exit EXIT

exec 9>"/tmp/bodycast-daily-backup.lock"
flock -n 9 || { step="another backup is still running"; exit 1; }

step="free disk space"
mkdir -p "$directory"
free_gb="$(df -Pk "$directory" | awk 'NR == 2 { print int($4 / 1048576) }')"
((free_gb >= min_free_gb)) || { echo "Only ${free_gb} GB free." >&2; exit 1; }

step="encryption key"
PRODUCTION_BACKUP_ENCRYPTION_KEY="$(<"$key_file")"
export PRODUCTION_BACKUP_ENCRYPTION_KEY

step="dump"
file="$directory/bodycast-$(date -u +%Y%m%dT%H%M%SZ).pgdump.enc"
unchecked="$file"
"$node_bin" "$repo/scripts/backup-postgres.mjs" --container "$container" --database "$db_name" --user "$db_user" \
  --output "$file" --confirm-production-backup read-only-production-snapshot >/dev/null

# Decrypting to the end proves the file is whole; the table of contents proves it is a usable dump.
step="reading the dump back"
tables="$("$node_bin" "$repo/scripts/production-backup-envelope.mjs" decrypt --input "$file" \
  | docker exec -i "$container" sh -c 'pg_restore --list | grep -c "TABLE DATA"; cat >/dev/null')"
((tables > 0))

if [[ "$(date +%u)" == "$restore_weekday" || "${1:-}" == "--restore-check" ]]; then
  step="full restore check"
  docker rm -f -v "$restore_container" >/dev/null 2>&1 || true
  docker run -d --name "$restore_container" --network none --memory 1g --cpus 1 \
    --label bodycast.environment=nonproduction --label bodycast.disposable=true \
    -e POSTGRES_USER=restore_check -e POSTGRES_HOST_AUTH_METHOD=trust \
    "$(docker inspect --format '{{.Config.Image}}' "$container")" >/dev/null
  for _ in $(seq 60); do
    docker exec "$restore_container" pg_isready -q -h 127.0.0.1 -U restore_check && break
    sleep 1
  done
  "$node_bin" "$repo/scripts/verify-postgres-restore.mjs" --container "$restore_container" --user restore_check \
    --backup "$file" --confirm-disposable-target nonproduction-disposable
fi

unchecked=""
step="removing old copies"
remove_old() { # pattern, how many to keep
  find "$directory" -maxdepth 1 -type f -name "$1" | sort -r | tail -n "+$(($2 + 1))" | while IFS= read -r old; do
    rm -- "$old"
  done
}
remove_old 'bodycast-*.pgdump.enc' "$keep"

report <<'SQL'
INSERT INTO "OperationsSignal" ("name", "kind") VALUES ('database_backup', 'heartbeat')
ON CONFLICT ("name") DO UPDATE SET "lastSeenAt" = now();
SQL
echo "Backup ready: $file ($(du -h "$file" | cut -f1), $tables tables)."

# After the database is safe: bot settings, the list of bots and the routes of the web server, without the logs.
if [[ -d "$bots/instances" ]]; then
  step="bot settings"
  bots_file="$directory/gymbeam-$(date -u +%Y%m%dT%H%M%SZ).tar.gz.enc"
  unchecked="$bots_file"
  # tar answers 1 when a file changed while it was read, which is normal next to a running bot.
  { tar -C / -czf - --warning=no-file-changed --exclude='*.log' --exclude='*/runtime-data/diagnostics' \
      "${bots#/}/.env" "${bots#/}/Caddyfile" "${bots#/}/instances" "${bots#/}/runtime/caddy-dynamic" "${bots_admin#/}" \
      || (($? == 1)); } | "$node_bin" "$repo/scripts/production-backup-envelope.mjs" encrypt --output "$bots_file" >/dev/null
  saved="$("$node_bin" "$repo/scripts/production-backup-envelope.mjs" decrypt --input "$bots_file" \
    | tar -tzf - | grep -cE '/instances/[^/]+/(\.env|appconfig\.json)$|/bots\.json$')"
  ((saved > 0))
  unchecked=""
  remove_old 'gymbeam-*.tar.gz.enc' "$keep_bots"
  echo "Bot settings ready: $bots_file ($(du -h "$bots_file" | cut -f1), $saved settings files)."
fi
