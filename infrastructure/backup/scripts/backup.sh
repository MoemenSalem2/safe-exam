#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./common.sh
source "${SCRIPT_DIR}/common.sh"

LOCK_FILE="/tmp/safeexam-backup-${SAFEEXAM_ENV:-default}.lock"
START_EPOCH="$(date +%s)"
TEMP_DUMP_FIFO=""

cleanup() {
  local rc=$?
  unset PGPASSWORD AWS_SECRET_ACCESS_KEY || true
  if [[ -n "${TEMP_DUMP_FIFO}" && -p "${TEMP_DUMP_FIFO}" ]]; then
    rm -f "${TEMP_DUMP_FIFO}" || true
  fi
  if [[ $rc -ne 0 ]]; then
    log_event "ERROR" "BACKUP_FAILED" "Encrypted PostgreSQL off-site backup failed" "{\"env\":\"${SAFEEXAM_ENV:-unknown}\",\"exit_code\":${rc}}" >&2
    write_status_file "FAILED" "" "0" "$rc" || true
  fi
}
trap cleanup EXIT

write_status_file() {
  local status="$1"
  local snapshot_id="$2"
  local size_bytes="$3"
  local exit_code="$4"
  local status_path="${STATUS_OUTPUT_PATH:-/var/lib/safeexam-backup/last-status.json}"
  local status_dir
  status_dir="$(dirname "$status_path")"
  if [[ -d "$status_dir" && -w "$status_dir" ]]; then
    local now_iso duration_sec
    now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    duration_sec=$(( $(date +%s) - START_EPOCH ))
    jq -cn \
      --arg ts "$now_iso" \
      --arg env "${SAFEEXAM_ENV:-unknown}" \
      --arg db "${POSTGRES_DB:-unknown}" \
      --arg status "$status" \
      --arg snap "$snapshot_id" \
      --argjson bytes "${size_bytes:-0}" \
      --argjson duration "$duration_sec" \
      --argjson rc "${exit_code:-0}" \
      '{timestamp:$ts, environment:$env, database:$db, status:$status, snapshot_id:$snap, total_bytes_processed:$bytes, duration_seconds:$duration, exit_code:$rc}' \
      > "${status_path}.tmp" && mv "${status_path}.tmp" "$status_path"
  fi
}

main() {
  load_backup_secrets

  # Enforce exclusive non-overlapping lock
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    log_event "ERROR" "BACKUP_OVERLAP_PREVENTED" "Another backup process holds lock ${LOCK_FILE}" >&2
    exit 11
  fi

  local pg_port="${POSTGRES_PORT:-5432}"
  local backup_timeout="${BACKUP_TIMEOUT_SECONDS:-1800}"
  local stdin_name="${SAFEEXAM_ENV}_${POSTGRES_DB}.dump"

  log_event "INFO" "BACKUP_STARTED" "Starting encrypted PostgreSQL stream backup" "{\"env\":\"${SAFEEXAM_ENV}\",\"database\":\"${POSTGRES_DB}\",\"role\":\"${POSTGRES_USER}\"}"

  # Verify PostgreSQL connectivity AND credentials BEFORE opening Restic stream
  if ! pg_isready -h "$POSTGRES_HOST" -p "$pg_port" -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
    log_event "ERROR" "POSTGRES_UNREACHABLE" "PostgreSQL preflight check failed" "{\"host\":\"${POSTGRES_HOST}\",\"database\":\"${POSTGRES_DB}\"}" >&2
    exit 12
  fi
  if ! psql -h "$POSTGRES_HOST" -p "$pg_port" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc 'SELECT 1;' >/dev/null 2>&1; then
    log_event "ERROR" "POSTGRES_AUTH_FAILED" "PostgreSQL backup authentication or query preflight failed" "{\"host\":\"${POSTGRES_HOST}\",\"database\":\"${POSTGRES_DB}\",\"role\":\"${POSTGRES_USER}\"}" >&2
    exit 12
  fi

  # Verify remote Restic repository exists & key unlocks it (never auto-init unless explicitly permitted)
  if ! restic cat config >/dev/null 2>&1; then
    if [[ "${AUTO_INIT_REPO:-false}" == "true" ]]; then
      log_event "WARN" "REPO_INITIALIZING" "Initializing new Restic repository (AUTO_INIT_REPO=true)"
      restic init >/dev/null
    else
      log_event "ERROR" "REPO_UNAVAILABLE" "Restic repository is unreachable, uninitialized, or decryption failed" >&2
      exit 13
    fi
  fi

  local restic_json_out err_pg err_restic
  err_pg="$(mktemp /tmp/pg_dump.err.XXXXXX)"
  err_restic="$(mktemp /tmp/restic.err.XXXXXX)"

  set +e
  restic_json_out="$(
    timeout --signal=TERM "${backup_timeout}" bash -c '
      set -o pipefail
      pg_dump -Fc --no-owner --no-acl -h "$1" -p "$2" -U "$3" -d "$4" 2>"$5" \
        | restic backup --stdin --stdin-filename "$6" \
            --tag "env:${7}" --tag "db:${4}" --tag "type:pg_dump_custom" \
            --json 2>"$8"
    ' _ "$POSTGRES_HOST" "$pg_port" "$POSTGRES_USER" "$POSTGRES_DB" "$err_pg" "$stdin_name" "$SAFEEXAM_ENV" "$err_restic"
  )"
  local pipe_rc=$?
  set -e

  local pg_err_msg restic_err_msg
  pg_err_msg="$(tr '\n' ' ' < "$err_pg" | head -c 400 || true)"
  restic_err_msg="$(tr '\n' ' ' < "$err_restic" | head -c 400 || true)"
  rm -f "$err_pg" "$err_restic"

  if [[ $pipe_rc -ne 0 ]]; then
    log_event "ERROR" "STREAM_BACKUP_FAILED" "pg_dump or Restic encryption/upload exited with failure" \
      "{\"pipe_exit_code\":${pipe_rc},\"pg_dump_stderr\":$(jq -Rn --arg s "$pg_err_msg" '$s'),\"restic_stderr\":$(jq -Rn --arg s "$restic_err_msg" '$s')}" >&2
    exit "${pipe_rc:-14}"
  fi

  local summary_line snapshot_id total_bytes
  summary_line="$(printf '%s\n' "$restic_json_out" | jq -c 'select(.message_type == "summary")' | tail -n1 || true)"
  snapshot_id="$(printf '%s\n' "$summary_line" | jq -r '.snapshot_id // empty')"
  total_bytes="$(printf '%s\n' "$summary_line" | jq -r '.total_bytes_processed // 0')"

  if [[ -z "$snapshot_id" || "${total_bytes:-0}" -le 0 ]]; then
    log_event "ERROR" "BACKUP_VERIFICATION_ABORTED" "Missing snapshot_id or zero bytes processed in Restic summary" >&2
    exit 15
  fi

  log_event "INFO" "BACKUP_UPLOADED" "Backup snapshot uploaded; running post-backup integrity verification" \
    "{\"snapshot_id\":\"${snapshot_id}\",\"total_bytes_processed\":${total_bytes}}"

  # Run mandatory post-backup verification against the newly recorded snapshot
  VERIFY_SNAPSHOT_ID="$snapshot_id" "${SCRIPT_DIR}/verify.sh"

  # Mark snapshot as verified ONLY after pg_dump exit 0 + non-zero bytes + restic integrity pass
  restic tag --add "verified:true" "$snapshot_id" >/dev/null

  write_status_file "SUCCESS" "$snapshot_id" "$total_bytes" 0

  local duration_sec=$(( $(date +%s) - START_EPOCH ))
  log_event "INFO" "BACKUP_COMPLETED" "Encrypted backup and integrity verification succeeded" \
    "{\"env\":\"${SAFEEXAM_ENV}\",\"database\":\"${POSTGRES_DB}\",\"snapshot_id\":\"${snapshot_id}\",\"total_bytes_processed\":${total_bytes},\"duration_seconds\":${duration_sec}}"
}

main "$@"
