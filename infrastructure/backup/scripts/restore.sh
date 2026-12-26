#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./common.sh
source "${SCRIPT_DIR}/common.sh"

main() {
  local snapshot_id="${1:-latest}"
  local target_host="${RESTORE_TARGET_HOST:-}"
  local target_port="${RESTORE_TARGET_PORT:-5432}"
  local target_db="${RESTORE_TARGET_DB:-}"
  local target_user="${RESTORE_TARGET_USER:-safe_exam_dev}"
  local target_pw_file="${RESTORE_TARGET_PASSWORD_FILE:-/run/secrets/restore_target_password}"

  if [[ -z "$target_host" || -z "$target_db" ]]; then
    log_event "ERROR" "RESTORE_ARGS_REQUIRED" "RESTORE_TARGET_HOST and RESTORE_TARGET_DB must be explicitly provided" >&2
    exit 30
  fi

  # Safety guard: refuse restoring directly into active production/UAT/dev databases unless explicitly authorized for DR
  if [[ ( "$target_db" == "safe_exam_db" || "$target_db" == "safe_exam_uat_db" ) && "${ALLOW_PRIMARY_DB_RESTORE:-false}" != "true" ]]; then
    log_event "ERROR" "RESTORE_GUARD_BLOCKED" "Refusing restore into primary database name '${target_db}' without explicit DR authorization (ALLOW_PRIMARY_DB_RESTORE=true)" >&2
    exit 31
  fi

  if [[ ! -r "$target_pw_file" ]]; then
    log_event "ERROR" "RESTORE_SECRETS_MISSING" "Restore target password file must be readable: ${target_pw_file}" >&2
    exit 32
  fi

  # Reuse common secret loader to enforce HTTPS RESTIC_REPOSITORY and S3/Restic credential checks
  POSTGRES_HOST="${POSTGRES_HOST:-$target_host}" \
  POSTGRES_USER="${POSTGRES_USER:-$target_user}" \
  PG_BACKUP_PASSWORD_FILE="$target_pw_file" \
    load_backup_secrets

  local start_epoch dump_filename resolved_snap
  start_epoch="$(date +%s)"
  dump_filename="${SAFEEXAM_ENV}_${POSTGRES_DB}.dump"

  if [[ "$snapshot_id" == "latest" ]]; then
    resolved_snap="$(restic snapshots --tag "env:${SAFEEXAM_ENV}" --tag "db:${POSTGRES_DB}" --tag "verified:true" --json | jq -r 'sort_by(.time) | last.short_id // empty')"
  else
    resolved_snap="$snapshot_id"
  fi

  if [[ -z "$resolved_snap" ]]; then
    log_event "ERROR" "RESTORE_SNAPSHOT_NOT_FOUND" "No Restic snapshot resolved for env=${SAFEEXAM_ENV} db=${POSTGRES_DB}" >&2
    exit 33
  fi

  log_event "INFO" "RESTORE_STARTED" "Streaming encrypted Restic dump into isolated restore PostgreSQL target" \
    "{\"snapshot_id\":\"${resolved_snap}\",\"target_host\":\"${target_host}\",\"target_db\":\"${target_db}\"}"

  set +e
  timeout --signal=TERM "${BACKUP_TIMEOUT_SECONDS:-1800}" bash -c '
    set -o pipefail
    restic dump "$1" "$2" | pg_restore --no-owner --no-acl --exit-on-error -h "$3" -p "$4" -U "$5" -d "$6"
  ' _ "$resolved_snap" "$dump_filename" "$target_host" "$target_port" "$target_user" "$target_db"
  local rc=$?
  set -e

  if [[ $rc -ne 0 ]]; then
    log_event "ERROR" "RESTORE_FAILED" "Restic dump or pg_restore failed" "{\"exit_code\":${rc}}" >&2
    exit "$rc"
  fi

  local duration_sec=$(( $(date +%s) - start_epoch ))
  log_event "INFO" "RESTORE_COMPLETED" "Encrypted snapshot restored cleanly into disposable/target database" \
    "{\"snapshot_id\":\"${resolved_snap}\",\"target_db\":\"${target_db}\",\"duration_seconds\":${duration_sec}}"
}

main "$@"
