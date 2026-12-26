#!/usr/bin/env bash
set -Eeuo pipefail

log_event() {
  local level="$1"
  local event="$2"
  local message="$3"
  local extra="${4:-}"
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [[ -n "$extra" ]]; then
    jq -cn --arg ts "$ts" --arg lvl "$level" --arg evt "$event" --arg msg "$message" --argjson meta "$extra" \
      '{timestamp:$ts, level:$lvl, event:$evt, message:$msg} + $meta'
  else
    jq -cn --arg ts "$ts" --arg lvl "$level" --arg evt "$event" --arg msg "$message" \
      '{timestamp:$ts, level:$lvl, event:$evt, message:$msg}'
  fi
}

require_nonempty_var() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    log_event "ERROR" "CONFIG_MISSING" "Required configuration variable ${name} is not set" >&2
    exit 1
  fi
}

load_backup_secrets() {
  require_nonempty_var "SAFEEXAM_ENV"
  require_nonempty_var "POSTGRES_HOST"
  require_nonempty_var "POSTGRES_DB"
  require_nonempty_var "POSTGRES_USER"
  require_nonempty_var "RESTIC_REPOSITORY"

  if [[ "$RESTIC_REPOSITORY" != s3:https://* ]]; then
    if [[ "${ALLOW_INSECURE_S3_TEST:-false}" == "true" && "$RESTIC_REPOSITORY" == s3:http://* ]]; then
      log_event "WARN" "LOCAL_S3_TEST_ENDPOINT" "Using local S3 integration harness over HTTP (never permitted for real remote off-site storage)"
    else
      log_event "ERROR" "INSECURE_REPOSITORY_URL" "RESTIC_REPOSITORY must enforce HTTPS transport (s3:https://...)" >&2
      exit 1
    fi
  fi

  local restic_pw_file="${RESTIC_PASSWORD_FILE:-/run/secrets/restic_password}"
  local pg_pw_file="${PG_BACKUP_PASSWORD_FILE:-/run/secrets/pg_backup_password}"
  local s3_env_file="${S3_CREDENTIALS_ENV_FILE:-/run/secrets/s3_credentials}"

  for f in "$restic_pw_file" "$pg_pw_file" "$s3_env_file"; do
    if [[ ! -r "$f" ]]; then
      log_event "ERROR" "SECRET_UNREADABLE" "Required secret file is missing or unreadable: ${f}" >&2
      exit 1
    fi
  done

  export RESTIC_PASSWORD_FILE="$restic_pw_file"
  export RESTIC_CACHE_DIR="${RESTIC_CACHE_DIR:-/tmp/restic-cache}"
  mkdir -p "$RESTIC_CACHE_DIR" 2>/dev/null || true
  # Read PostgreSQL backup password from secret file into PGPASSWORD (never CLI arguments)
  PGPASSWORD="$(tr -d '\r\n' < "$pg_pw_file")"
  export PGPASSWORD
  if [[ -z "$PGPASSWORD" ]]; then
    log_event "ERROR" "SECRET_EMPTY" "PostgreSQL password file is empty" >&2
    exit 1
  fi

  # Load S3 credentials (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, optional AWS_DEFAULT_REGION)
  # shellcheck disable=SC1090
  set -a
  source "$s3_env_file"
  set +a

  require_nonempty_var "AWS_ACCESS_KEY_ID"
  require_nonempty_var "AWS_SECRET_ACCESS_KEY"
}
