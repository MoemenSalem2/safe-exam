#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./common.sh
source "${SCRIPT_DIR}/common.sh"

main() {
  load_backup_secrets

  local target_snap="${VERIFY_SNAPSHOT_ID:-}"
  local max_age_hours="${VERIFY_MAX_AGE_HOURS:-26}"
  local check_subset="${RESTIC_CHECK_SUBSET:-10%}"

  local snaps_json latest_snap latest_id latest_time
  if [[ -n "$target_snap" ]]; then
    snaps_json="$(restic snapshots --tag "env:${SAFEEXAM_ENV}" --tag "db:${POSTGRES_DB}" --json)"
    latest_snap="$(printf '%s' "$snaps_json" | jq -c --arg sid "$target_snap" 'map(select(.id == $sid or .short_id == $sid)) | .[0] // empty')"
  else
    snaps_json="$(restic snapshots --tag "env:${SAFEEXAM_ENV}" --tag "db:${POSTGRES_DB}" --tag "verified:true" --json)"
    latest_snap="$(printf '%s' "$snaps_json" | jq -c 'sort_by(.time) | last // empty')"
  fi

  if [[ -z "$latest_snap" ]]; then
    log_event "ERROR" "VERIFY_NO_SNAPSHOT" "No matching Restic snapshot found for env=${SAFEEXAM_ENV} db=${POSTGRES_DB}" >&2
    exit 21
  fi

  latest_id="$(printf '%s' "$latest_snap" | jq -r '.short_id')"
  latest_time="$(printf '%s' "$latest_snap" | jq -r '.time')"

  # Verify snapshot freshness (fail closed if timestamp cannot be parsed)
  local snap_epoch now_epoch age_seconds max_age_seconds
  if ! snap_epoch="$(date -d "${latest_time}" +%s 2>/dev/null)"; then
    log_event "ERROR" "VERIFY_INVALID_TIMESTAMP" "Failed to parse snapshot timestamp" \
      "{\"snapshot_id\":\"${latest_id}\",\"snapshot_time\":\"${latest_time}\"}" >&2
    exit 23
  fi
  now_epoch="$(date -u +%s)"
  age_seconds=$(( now_epoch - snap_epoch ))
  max_age_seconds=$(( max_age_hours * 3600 ))

  if [[ $age_seconds -gt $max_age_seconds ]]; then
    log_event "ERROR" "VERIFY_STALE_BACKUP" "Latest backup snapshot exceeds max age threshold" \
      "{\"snapshot_id\":\"${latest_id}\",\"age_seconds\":${age_seconds},\"max_age_seconds\":${max_age_seconds}}" >&2
    exit 22
  fi

  # Verify encrypted repository structure and subset/full data integrity
  if [[ "$check_subset" == "100%" ]]; then
    restic check --read-data >/dev/null
  else
    restic check --read-data-subset="${check_subset}" >/dev/null
  fi

  log_event "INFO" "VERIFY_PASSED" "Restic snapshot existence, tags, freshness, and integrity check passed" \
    "{\"env\":\"${SAFEEXAM_ENV}\",\"database\":\"${POSTGRES_DB}\",\"snapshot_id\":\"${latest_id}\",\"snapshot_time\":\"${latest_time}\",\"check_subset\":\"${check_subset}\"}"
}

main "$@"
